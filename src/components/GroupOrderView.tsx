import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Loader2,
  Lock,
  Minus,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react';
import type { UserProfileDTO } from '../../shared/types/auth.ts';
import type {
  RestaurantDiscoveryResponse,
  RestaurantMenuResponse,
} from '../../shared/types/commerce.ts';
import type {
  GroupOrderPreviewResponse,
  GroupOrderSessionDTO,
  GroupOrderSummaryDTO,
} from '../../shared/types/groupOrder.ts';
import {
  addGroupOrderItem,
  ApiError,
  closeGroupOrder,
  createGroupOrder,
  fetchGroupOrder,
  fetchGroups,
  fetchRestaurantMenu,
  fetchRestaurants,
  isUnauthorizedError,
  joinGroupOrder,
  placeGroupOrder,
  previewGroupOrder,
  removeGroupOrderItem,
  updateGroupOrderItem,
} from '../api/apiClient.ts';

interface GroupOrderViewProps {
  token: string;
  userProfile: UserProfileDTO;
  initialJoinCode?: string | null;
  /** Optional initial snapshots (used in SSR/unit tests). */
  initialGroups?: GroupOrderSummaryDTO[];
  initialActiveGroup?: GroupOrderSessionDTO | null;
  onOrderCreated: (orderId: string, groupId?: string) => void;
  onUnauthorized: () => void;
  onNotify: (kind: 'error' | 'info' | 'success', message: string) => void;
}

const STATUS_BADGE_CLASSES: Record<string, string> = {
  OPEN: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  PREVIEWED: 'bg-amber-50 text-amber-700 border-amber-200',
  ORDERED: 'bg-purple-50 text-purple-700 border-purple-200',
  CLOSED: 'bg-stone-100 text-stone-600 border-stone-200',
  EXPIRED: 'bg-rose-50 text-rose-700 border-rose-200',
};

export function GroupOrderView({
  token,
  userProfile,
  initialJoinCode = null,
  initialGroups,
  initialActiveGroup = null,
  onOrderCreated,
  onUnauthorized,
  onNotify,
}: GroupOrderViewProps) {
  const [groups, setGroups] = useState<GroupOrderSummaryDTO[]>(initialGroups ?? []);
  const [activeGroup, setActiveGroup] = useState<GroupOrderSessionDTO | null>(initialActiveGroup);
  const [loadingList, setLoadingList] = useState(initialGroups === undefined);
  const [loadingRoom, setLoadingRoom] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Create form state
  const [title, setTitle] = useState('');
  const [restaurants, setRestaurants] = useState<RestaurantDiscoveryResponse['restaurants']>([]);
  const [loadingRestaurants, setLoadingRestaurants] = useState(true);
  const [selectedRestaurantId, setSelectedRestaurantId] = useState('');
  const [creating, setCreating] = useState(false);

  // Join form state
  const [joinCodeInput, setJoinCodeInput] = useState(initialJoinCode ?? '');
  const [joining, setJoining] = useState(false);

  // Active room menu & item actions
  const [menu, setMenu] = useState<RestaurantMenuResponse | null>(null);
  const [loadingMenu, setLoadingMenu] = useState(false);
  const [mutatingDishId, setMutatingDishId] = useState<string | null>(null);
  const [mutatingItemId, setMutatingItemId] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  // Owner preview & confirmation checkout
  const [preview, setPreview] = useState<GroupOrderPreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [checkingOut, setCheckingOut] = useState(false);
  const [closing, setClosing] = useState(false);

  const loadList = useCallback(async () => {
    setLoadingList(true);
    try {
      const list = await fetchGroups(token);
      setGroups(list);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      setErrorBanner(err instanceof ApiError ? err.message : 'Could not load group orders.');
    } finally {
      setLoadingList(false);
    }
  }, [token, onUnauthorized]);

  const syncGroupSummary = useCallback((fresh: GroupOrderSessionDTO) => {
    setGroups((prev) => {
      const idx = prev.findIndex((g) => g.id === fresh.id);
      if (idx === -1) return prev;
      const next = [...prev];
      next[idx] = {
        ...next[idx],
        title: fresh.title,
        status: fresh.status,
        memberCount: fresh.memberCount,
        itemCount: fresh.itemCount,
        subtotal: fresh.subtotal,
        orderId: fresh.orderId,
        currentUserRole: fresh.currentUserRole,
        updatedAt: fresh.updatedAt,
      };
      return next;
    });
  }, []);

  const loadRestaurants = useCallback(async () => {
    setLoadingRestaurants(true);
    try {
      const res = await fetchRestaurants(token, {
        city: userProfile.city,
        openOnly: true,
      });
      setRestaurants(res.restaurants);
      if (res.restaurants.length > 0) {
        setSelectedRestaurantId((prev) => prev || res.restaurants[0].id);
      }
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
      }
    } finally {
      setLoadingRestaurants(false);
    }
  }, [token, userProfile.city, onUnauthorized]);

  const openRoom = useCallback(
    async (groupId: string) => {
      setLoadingRoom(true);
      setErrorBanner(null);
      setPreview(null);
      setAcknowledged(false);
      try {
        const detail = await fetchGroupOrder(token, groupId);
        setActiveGroup(detail);
        syncGroupSummary(detail);
      } catch (err) {
        if (isUnauthorizedError(err)) {
          onUnauthorized();
          return;
        }
        setErrorBanner(err instanceof ApiError ? err.message : 'Failed to load group room.');
      } finally {
        setLoadingRoom(false);
      }
    },
    [token, onUnauthorized, syncGroupSummary]
  );

  useEffect(() => {
    void loadList();
    void loadRestaurants();
  }, [loadList, loadRestaurants]);

  useEffect(() => {
    if (!activeGroup) {
      setMenu(null);
      return;
    }
    let cancelled = false;
    setLoadingMenu(true);
    fetchRestaurantMenu(token, activeGroup.restaurant.id)
      .then((data) => {
        if (!cancelled) setMenu(data);
      })
      .catch(() => {
        if (!cancelled) setMenu(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingMenu(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, activeGroup?.restaurant.id]);

  // Lightweight polling while inside an open room so participants see shared cart updates
  useEffect(() => {
    if (!activeGroup || (activeGroup.status !== 'OPEN' && activeGroup.status !== 'PREVIEWED')) {
      return;
    }
    const timer = window.setInterval(() => {
      fetchGroupOrder(token, activeGroup.id)
        .then((fresh) => {
          setActiveGroup(fresh);
          syncGroupSummary(fresh);
        })
        .catch(() => {});
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [token, activeGroup?.id, activeGroup?.status, syncGroupSummary]);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!selectedRestaurantId) {
      setErrorBanner('Please choose an open restaurant for the group order.');
      return;
    }
    setCreating(true);
    setErrorBanner(null);
    try {
      const created = await createGroupOrder(token, {
        restaurantId: selectedRestaurantId,
        title: title.trim() || `${userProfile.name.split(' ')[0]}'s Group Feast`,
      });
      setTitle('');
      setActiveGroup(created);
      setPreview(null);
      setAcknowledged(false);
      await loadList();
      onNotify('success', `Group created! Share code ${created.joinCode} with friends.`);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      setErrorBanner(err instanceof ApiError ? err.message : 'Failed to create group.');
    } finally {
      setCreating(false);
    }
  }

  async function handleJoin(e: FormEvent) {
    e.preventDefault();
    const raw = joinCodeInput.trim();
    if (!raw) {
      setErrorBanner('Enter a join code or paste a group share link.');
      return;
    }
    setJoining(true);
    setErrorBanner(null);
    try {
      const joined = await joinGroupOrder(token, raw);
      setJoinCodeInput('');
      setActiveGroup(joined);
      setPreview(null);
      setAcknowledged(false);
      await loadList();
      onNotify('success', `Joined "${joined.title}"!`);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      setErrorBanner(err instanceof ApiError ? err.message : 'Could not join group.');
    } finally {
      setJoining(false);
    }
  }

  async function handleAddDish(dishId: string) {
    if (!activeGroup) return;
    setMutatingDishId(dishId);
    setErrorBanner(null);
    setPreview(null);
    setAcknowledged(false);
    try {
      const updated = await addGroupOrderItem(token, activeGroup.id, { dishId, quantity: 1 });
      setActiveGroup(updated);
      await loadList();
      onNotify('success', 'Dish added to shared group cart.');
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      setErrorBanner(
        err instanceof ApiError ? err.message : 'Dish could not be added to the group cart.'
      );
    } finally {
      setMutatingDishId(null);
    }
  }

  async function handleUpdateQty(itemId: string, quantity: number) {
    if (!activeGroup) return;
    setMutatingItemId(itemId);
    setErrorBanner(null);
    setPreview(null);
    setAcknowledged(false);
    try {
      const updated =
        quantity <= 0
          ? await removeGroupOrderItem(token, activeGroup.id, itemId)
          : await updateGroupOrderItem(token, activeGroup.id, itemId, quantity);
      setActiveGroup(updated);
      await loadList();
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      setErrorBanner(err instanceof ApiError ? err.message : 'Could not update item.');
    } finally {
      setMutatingItemId(null);
    }
  }

  async function handlePreview() {
    if (!activeGroup) return;
    setPreviewing(true);
    setErrorBanner(null);
    setAcknowledged(false);
    try {
      const result = await previewGroupOrder(token, activeGroup.id);
      setPreview(result);
      setActiveGroup(result.group);
      onNotify('info', 'Group Safety Receipt ready. Review and confirm explicitly.');
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      setErrorBanner(err instanceof ApiError ? err.message : 'Group preview failed.');
    } finally {
      setPreviewing(false);
    }
  }

  async function handlePlaceGroupOrder() {
    if (!activeGroup || !preview) return;
    if (preview.requires_acknowledgement && !acknowledged) {
      setErrorBanner('Please check the explicit acknowledgement box before placing the order.');
      return;
    }
    setCheckingOut(true);
    setErrorBanner(null);
    try {
      const result = await placeGroupOrder(token, activeGroup.id, {
        confirmation_id: preview.confirmation_id,
        acknowledge: acknowledged || !preview.requires_acknowledgement,
      });
      setActiveGroup(result.group);
      syncGroupSummary(result.group);
      setPreview(null);
      setAcknowledged(false);
      await loadList();
      onNotify('success', `Group order placed! Tracking ID: ${result.orderId.slice(0, 8)}…`);
      onOrderCreated(result.orderId, result.group.id);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      setErrorBanner(err instanceof ApiError ? err.message : 'Checkout failed.');
    } finally {
      setCheckingOut(false);
    }
  }

  async function handleCloseGroup() {
    if (!activeGroup) return;
    setClosing(true);
    setErrorBanner(null);
    try {
      const closed = await closeGroupOrder(token, activeGroup.id);
      setActiveGroup(closed);
      setPreview(null);
      await loadList();
      onNotify('info', 'Group order session closed.');
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      setErrorBanner(err instanceof ApiError ? err.message : 'Could not close group session.');
    } finally {
      setClosing(false);
    }
  }

  function handleCopyShareLink() {
    if (!activeGroup) return;
    const shareUrl =
      typeof window !== 'undefined'
        ? `${window.location.origin}/groups?join=${activeGroup.joinCode}`
        : `/groups?join=${activeGroup.joinCode}`;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(shareUrl);
    }
    setCopiedLink(true);
    onNotify('success', `Copied share link for code ${activeGroup.joinCode}`);
    window.setTimeout(() => setCopiedLink(false), 2000);
  }

  const isOwner = activeGroup?.currentUserRole === 'owner';
  const isEditable =
    activeGroup !== null && (activeGroup.status === 'OPEN' || activeGroup.status === 'PREVIEWED');

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 py-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 rounded-3xl border border-[#e6d8ec]/90 bg-white/75 backdrop-blur-xl p-6 shadow-sm">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e7d6ee] bg-[#f7f0fb] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#6b3fa0]">
            <Users className="h-3.5 w-3.5" />
            Shared Dining Sanctuary
          </span>
          <h1 className="mt-2.5 text-2xl sm:text-3xl font-bold tracking-tight text-[#2c1e35]">
            Group Ordering
          </h1>
          <p className="mt-1 text-sm text-[#6a5875] max-w-2xl">
            Dine together safely. Twiggy Genie automatically enforces the{' '}
            <span className="font-semibold text-[#2c1e35]">strictest diet</span> and the{' '}
            <span className="font-semibold text-[#2c1e35]">union of all participant allergens</span>{' '}
            across the shared cart.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadList();
            if (activeGroup) void openRoom(activeGroup.id);
          }}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#dfcfe7] bg-white px-4 py-2.5 text-sm font-medium text-[#2c1e35] shadow-sm hover:bg-[#faf5fc] transition-colors cursor-pointer shrink-0"
        >
          <RefreshCw className="h-4 w-4 text-[#6b3fa0]" />
          Refresh
        </button>
      </div>

      {errorBanner && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-rose-50/95 px-4 py-3 text-sm text-rose-800"
        >
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span className="flex-1">{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="text-rose-500 hover:text-rose-800 cursor-pointer"
          >
            <XCircle className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Create & Join Forms */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={handleCreate}
          className="rounded-3xl border border-[#e6d8ec]/90 bg-white/80 backdrop-blur-xl p-6 shadow-sm space-y-4"
        >
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#6b3fa0] to-[#b85d8e] text-white">
              <Plus className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-base font-bold text-[#2c1e35]">Create Group Order</h2>
              <p className="text-xs text-[#756280]">Start a session and share the join code.</p>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label
                htmlFor="group-title-input"
                className="block text-xs font-semibold text-[#5a4766] mb-1"
              >
                Group Name
              </label>
              <input
                id="group-title-input"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Friday Team Lunch"
                className="w-full rounded-xl border border-[#dfd1e6] bg-[#fcf9fe] px-3.5 py-2.5 text-sm text-[#2c1e35] placeholder:text-[#9c8aa8] focus:border-[#7c4d9f] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="group-restaurant-select"
                className="block text-xs font-semibold text-[#5a4766] mb-1"
              >
                Open Restaurant ({userProfile.city})
              </label>
              <select
                id="group-restaurant-select"
                value={selectedRestaurantId}
                onChange={(e) => setSelectedRestaurantId(e.target.value)}
                className="w-full rounded-xl border border-[#dfd1e6] bg-[#fcf9fe] px-3.5 py-2.5 text-sm text-[#2c1e35] focus:border-[#7c4d9f] focus:outline-none"
              >
                {loadingRestaurants ? (
                  <option value="">Loading open restaurants…</option>
                ) : restaurants.length === 0 ? (
                  <option value="">No open safe restaurants available</option>
                ) : (
                  restaurants.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.id}) — {r.cuisine} · ★{r.rating}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={creating || !selectedRestaurantId}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#3a2449] via-[#5c3673] to-[#8c4b6e] px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-[#5c3673]/20 hover:opacity-95 disabled:opacity-50 cursor-pointer"
          >
            {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Users className="h-4 w-4" />}
            Create Group Session
          </button>
        </form>

        <form
          onSubmit={handleJoin}
          className="rounded-3xl border border-[#e6d8ec]/90 bg-white/80 backdrop-blur-xl p-6 shadow-sm space-y-4 flex flex-col justify-between"
        >
          <div className="space-y-4">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#b85d8e] to-[#d99b43] text-white">
                <UserPlus className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-base font-bold text-[#2c1e35]">Join Group Order</h2>
                <p className="text-xs text-[#756280]">
                  Enter a friend&apos;s join code or paste their share link.
                </p>
              </div>
            </div>

            <div>
              <label
                htmlFor="group-join-code-input"
                className="block text-xs font-semibold text-[#5a4766] mb-1"
              >
                Join Code or Invite Link
              </label>
              <input
                id="group-join-code-input"
                type="text"
                value={joinCodeInput}
                onChange={(e) => setJoinCodeInput(e.target.value)}
                placeholder="e.g., K7M4P9XR or https://.../groups?join=K7M4P9XR"
                className="w-full rounded-xl border border-[#dfd1e6] bg-[#fcf9fe] px-3.5 py-2.5 text-sm text-[#2c1e35] placeholder:text-[#9c8aa8] focus:border-[#7c4d9f] focus:outline-none"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={joining || !joinCodeInput.trim()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-[#7c4d9f] bg-[#f7f0fb] px-4 py-2.5 text-sm font-semibold text-[#4d2c69] hover:bg-[#efe3f7] disabled:opacity-50 cursor-pointer"
          >
            {joining ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
            Join Group
          </button>
        </form>
      </div>

      {/* Main layout: Group list + Active Room */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* My Groups List */}
        <aside className="lg:col-span-4 rounded-3xl border border-[#e6d8ec]/90 bg-white/75 backdrop-blur-xl p-5 shadow-sm space-y-3 h-fit">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-[0.08em] text-[#5a4766]">
              My Groups ({groups.length})
            </h2>
          </div>

          {loadingList ? (
            <div className="flex items-center gap-2 py-8 justify-center text-sm text-[#756280]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading groups…
            </div>
          ) : groups.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-[#dfd1e6] bg-[#faf6fc] p-5 text-center text-sm text-[#756280]">
              No group orders yet. Create one or join with a friend&apos;s code.
            </p>
          ) : (
            <div className="space-y-2.5">
              {groups.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => void openRoom(g.id)}
                  className={`w-full text-left rounded-2xl border p-3.5 transition-all cursor-pointer ${
                    activeGroup?.id === g.id
                      ? 'border-[#6b3fa0] bg-[#f7f0fb] shadow-sm'
                      : 'border-[#e8dcef] bg-white/80 hover:bg-[#faf6fc]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-sm text-[#2c1e35] truncate">{g.title}</span>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                        STATUS_BADGE_CLASSES[g.status] ?? STATUS_BADGE_CLASSES.CLOSED
                      }`}
                    >
                      {g.status}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[#6a5875] truncate">
                    {g.restaurantName} · Code: <span className="font-mono font-semibold">{g.joinCode}</span>
                  </p>
                  <div className="mt-2 flex items-center justify-between text-[11px] text-[#7c6988]">
                    <span>
                      {g.currentUserRole === 'owner' ? 'Owner' : 'Participant'} · {g.memberCount} member
                      {g.memberCount === 1 ? '' : 's'}
                    </span>
                    <span className="font-semibold text-[#2c1e35] tabular-nums">
                      {g.itemCount} items · ₹{g.subtotal}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </aside>

        {/* Active Group Room */}
        <section className="lg:col-span-8 space-y-5">
          {loadingRoom ? (
            <div className="rounded-3xl border border-[#e6d8ec]/90 bg-white/75 p-12 flex items-center justify-center gap-2 text-sm text-[#756280]">
              <Loader2 className="h-5 w-5 animate-spin" />
              Loading group room…
            </div>
          ) : !activeGroup ? (
            <div className="rounded-3xl border border-dashed border-[#dfd1e6] bg-white/60 p-12 text-center space-y-2">
              <Users className="h-8 w-8 mx-auto text-[#9c7fb3]" />
              <p className="text-base font-semibold text-[#2c1e35]">Select or create a group room</p>
              <p className="text-sm text-[#756280]">
                Participants can add attributed dishes while Twiggy Genie guards everyone&apos;s allergies and diets.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Room Header */}
              <div className="rounded-3xl border border-[#e6d8ec]/90 bg-white/85 backdrop-blur-xl p-6 shadow-sm space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-xl font-bold text-[#2c1e35]">{activeGroup.title}</h2>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase ${
                          STATUS_BADGE_CLASSES[activeGroup.status] ?? STATUS_BADGE_CLASSES.CLOSED
                        }`}
                      >
                        {activeGroup.status}
                      </span>
                      <span className="rounded-full bg-[#f5eef9] px-2.5 py-0.5 text-[11px] font-semibold text-[#6b3fa0]">
                        {isOwner ? 'You are Owner' : 'Participant'}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-[#6a5875]">
                      {activeGroup.restaurant.name} ({activeGroup.restaurant.id}) ·{' '}
                      {activeGroup.restaurant.city} · {activeGroup.restaurant.cuisine} ·{' '}
                      {activeGroup.restaurant.openHours}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopyShareLink}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#dfcfe7] bg-[#faf6fc] px-3 py-2 text-xs font-semibold text-[#4d2c69] hover:bg-[#f2e8f8] cursor-pointer"
                    >
                      {copiedLink ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      Code: <span className="font-mono">{activeGroup.joinCode}</span>
                    </button>
                    {isOwner && isEditable && (
                      <button
                        type="button"
                        onClick={handleCloseGroup}
                        disabled={closing}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Close Group
                      </button>
                    )}
                  </div>
                </div>

                {/* Participants */}
                <div className="border-t border-[#efe5f4] pt-4">
                  <p className="text-xs font-bold uppercase tracking-[0.08em] text-[#756280] mb-2.5">
                    Participants ({activeGroup.memberCount})
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {activeGroup.members.map((m) => (
                      <div
                        key={m.userId}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#e6d8ec] bg-[#fcf9fe] px-3 py-1.5 text-xs text-[#2c1e35]"
                      >
                        {m.role === 'owner' && <Crown className="h-3.5 w-3.5 text-[#c6923a]" />}
                        <span className="font-semibold">{m.name}</span>
                        <span className="text-[#8d799b]">·</span>
                        <span className="uppercase text-[10px] font-bold text-[#6b3fa0]">{m.diet}</span>
                        {m.allergens.length > 0 && (
                          <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                            no {m.allergens.join(', ')}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Group-wide Safety Summary */}
              <div
                className={`rounded-3xl border p-5 space-y-2 ${
                  activeGroup.safetySummary.hasUnsafeItems
                    ? 'border-rose-300 bg-rose-50/90'
                    : activeGroup.safetySummary.dietaryConflicts.length > 0 ||
                        activeGroup.safetySummary.cityMismatch
                      ? 'border-amber-200 bg-amber-50/85'
                      : 'border-emerald-200 bg-emerald-50/80'
                }`}
              >
                <div className="flex items-center gap-2 text-sm font-bold text-[#2c1e35]">
                  {activeGroup.safetySummary.hasUnsafeItems ? (
                    <ShieldAlert className="h-4 w-4 text-rose-600" />
                  ) : (
                    <ShieldCheck className="h-4 w-4 text-emerald-700" />
                  )}
                  Group Safety Shield
                </div>
                <p className="text-xs text-[#4a3a56]">
                  Enforcing strictest diet:{' '}
                  <strong className="uppercase">{activeGroup.safetySummary.strictestDiet}</strong> ·
                  Union of excluded allergens:{' '}
                  <strong>
                    {activeGroup.safetySummary.unionAllergens.length > 0
                      ? activeGroup.safetySummary.unionAllergens.join(', ')
                      : 'none'}
                  </strong>
                  {activeGroup.safetySummary.estimatedEtaMinutes !== null && (
                    <> · Estimated ETA: ~{activeGroup.safetySummary.estimatedEtaMinutes} min</>
                  )}
                </p>
                {activeGroup.safetySummary.dietaryConflicts.map((note, idx) => (
                  <p key={idx} className="text-xs text-amber-800">
                    • {note}
                  </p>
                ))}
                {activeGroup.safetySummary.unsafeItemMessages.map((msg, idx) => (
                  <p key={idx} className="text-xs font-semibold text-rose-700">
                    • {msg}
                  </p>
                ))}
                {activeGroup.safetySummary.limitations.map((msg, idx) => (
                  <p key={idx} className="text-xs text-[#6a5875]">
                    • {msg}
                  </p>
                ))}
              </div>

              {/* Shared Cart with Attribution */}
              <div className="rounded-3xl border border-[#e6d8ec]/90 bg-white/85 backdrop-blur-xl p-6 shadow-sm space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ShoppingBag className="h-4 w-4 text-[#6b3fa0]" />
                    <h3 className="text-base font-bold text-[#2c1e35]">
                      Shared Cart ({activeGroup.itemCount} items)
                    </h3>
                  </div>
                  <span className="text-lg font-bold text-[#2c1e35] tabular-nums">
                    ₹{activeGroup.subtotal}
                  </span>
                </div>

                {activeGroup.items.length === 0 ? (
                  <p className="rounded-2xl border border-dashed border-[#dfd1e6] bg-[#faf6fc] py-6 text-center text-sm text-[#756280]">
                    Shared cart is empty. Pick eligible dishes below to start!
                  </p>
                ) : (
                  <div className="divide-y divide-[#f0e7f5]">
                    {activeGroup.items.map((item) => {
                      const canEdit = isEditable && item.addedByUserId === userProfile.userId;
                      return (
                        <div key={item.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-sm text-[#2c1e35]">
                                {item.dishName}
                              </span>
                              <span className="rounded-full bg-[#f5eef9] px-2 py-0.5 text-[10px] font-semibold text-[#6b3fa0]">
                                Added by {item.addedByName}
                              </span>
                              {!item.eligible && (
                                <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                                  UNSAFE FOR GROUP
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#756280]">
                              ₹{item.unitPrice} each · Line total: ₹{item.lineTotal}
                              {item.allergens.length > 0 && ` · allergens: ${item.allergens.join(', ')}`}
                            </p>
                            {item.violations.map((v, idx) => (
                              <p key={idx} className="text-xs font-medium text-rose-700">
                                {v.message}
                              </p>
                            ))}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {canEdit ? (
                              <>
                                <button
                                  type="button"
                                  disabled={mutatingItemId === item.id}
                                  onClick={() => void handleUpdateQty(item.id, item.quantity - 1)}
                                  aria-label={`Decrease quantity for ${item.dishName}`}
                                  className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[#dfd1e6] bg-white hover:bg-[#f7f0fb] cursor-pointer disabled:opacity-50"
                                >
                                  <Minus className="h-3.5 w-3.5" />
                                </button>
                                <span className="w-6 text-center text-sm font-semibold tabular-nums">
                                  {item.quantity}
                                </span>
                                <button
                                  type="button"
                                  disabled={mutatingItemId === item.id}
                                  onClick={() => void handleUpdateQty(item.id, item.quantity + 1)}
                                  aria-label={`Increase quantity for ${item.dishName}`}
                                  className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[#dfd1e6] bg-white hover:bg-[#f7f0fb] cursor-pointer disabled:opacity-50"
                                >
                                  <Plus className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={mutatingItemId === item.id}
                                  onClick={() => void handleUpdateQty(item.id, 0)}
                                  aria-label={`Remove ${item.dishName}`}
                                  className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100 cursor-pointer disabled:opacity-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-lg bg-[#f6f1f8] px-2.5 py-1 text-xs text-[#756280]">
                                <Lock className="h-3 w-3" />
                                Qty {item.quantity}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Owner-only checkout controls */}
                <div className="border-t border-[#efe5f4] pt-4">
                  {activeGroup.status === 'ORDERED' && activeGroup.orderId ? (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
                      <div className="flex items-center gap-2 text-sm font-semibold text-emerald-800">
                        <CheckCircle2 className="h-5 w-5" />
                        Group order placed!
                      </div>
                      <button
                        type="button"
                        onClick={() => onOrderCreated(activeGroup.orderId!, activeGroup.id)}
                        className="rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 cursor-pointer"
                      >
                        Track Order
                      </button>
                    </div>
                  ) : !isEditable ? (
                    <p className="text-sm text-[#756280]">
                      This group order is <strong>{activeGroup.status.toLowerCase()}</strong> and can no longer be checked out.
                    </p>
                  ) : !isOwner ? (
                    <p className="inline-flex items-center gap-2 text-xs text-[#6a5875]">
                      <Lock className="h-3.5 w-3.5" />
                      Only the group owner ({activeGroup.ownerName}) can preview and place the final group order.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      <button
                        type="button"
                        onClick={handlePreview}
                        disabled={
                          previewing ||
                          activeGroup.items.length === 0 ||
                          activeGroup.safetySummary.hasUnsafeItems
                        }
                        className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#3a2449] via-[#5c3673] to-[#8c4b6e] px-5 py-2.5 text-sm font-semibold text-white shadow-md hover:opacity-95 disabled:opacity-50 cursor-pointer"
                      >
                        {previewing ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <ShieldCheck className="h-4 w-4" />
                        )}
                        Preview Group Safety Receipt
                      </button>

                      {preview && (
                        <div className="rounded-2xl border border-[#d6bfdf] bg-[#faf5fc] p-4 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm font-bold text-[#2c1e35]">
                              Safety Receipt Ready
                            </span>
                            <span className="text-[11px] font-mono text-[#6b3fa0]">
                              Confirmation: {preview.confirmation_id.slice(0, 12)}…
                            </span>
                          </div>
                          <p className="text-xs text-[#5a4766]">
                            Total: <strong>₹{preview.safety_receipt.pricing.total}</strong> · Diet:{' '}
                            <strong className="uppercase">
                              {preview.safety_receipt.dietChecked.userDiet}
                            </strong>{' '}
                            · ETA: ~{preview.safety_receipt.eta.estimatedMinutes} min
                          </p>
                          {preview.acknowledgement_reasons.map((r, i) => (
                            <p key={i} className="text-xs font-medium text-amber-800">
                              • {r}
                            </p>
                          ))}
                          {preview.requires_acknowledgement && (
                            <label className="flex items-start gap-2 text-xs text-[#2c1e35] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={acknowledged}
                                onChange={(e) => setAcknowledged(e.target.checked)}
                                className="mt-0.5 rounded border-[#bfa7cb]"
                              />
                              I explicitly acknowledge the budget/high-value threshold and confirm this group order.
                            </label>
                          )}
                          <button
                            type="button"
                            onClick={handlePlaceGroupOrder}
                            disabled={
                              checkingOut || (preview.requires_acknowledgement && !acknowledged)
                            }
                            className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                          >
                            {checkingOut ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-4 w-4" />
                            )}
                            Confirm &amp; Place Group Order
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Add Dishes from Group Restaurant */}
              {isEditable && (
                <div className="rounded-3xl border border-[#e6d8ec]/90 bg-white/80 backdrop-blur-xl p-6 shadow-sm space-y-4">
                  <h3 className="text-base font-bold text-[#2c1e35]">
                    Add Dishes from {activeGroup.restaurant.name}
                  </h3>
                  {loadingMenu ? (
                    <div className="flex items-center gap-2 py-4 text-sm text-[#756280]">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading menu…
                    </div>
                  ) : !menu || menu.items.length === 0 ? (
                    <p className="text-sm text-[#756280]">Menu unavailable.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-96 overflow-y-auto pr-1">
                      {menu.items.map((dish) => (
                        <div
                          key={dish.dishId}
                          className="rounded-2xl border border-[#ebe0f1] bg-white p-3.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#2c1e35] truncate">
                              {dish.name}
                            </p>
                            <p className="text-xs text-[#756280]">
                              ₹{dish.price} · {dish.vegType}
                              {dish.jainFriendly ? ' · Jain' : ''}
                              {(dish.allergens ?? []).length > 0 ? ` · ${(dish.allergens ?? []).join(', ')}` : ''}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={mutatingDishId === dish.dishId}
                            onClick={() => void handleAddDish(dish.dishId)}
                            className="shrink-0 inline-flex items-center gap-1 rounded-xl border border-[#d6bfdf] bg-[#f7f0fb] px-3 py-1.5 text-xs font-semibold text-[#4d2c69] hover:bg-[#ede0f5] cursor-pointer disabled:opacity-50"
                          >
                            {mutatingDishId === dish.dishId ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Plus className="h-3.5 w-3.5" />
                            )}
                            Add
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
