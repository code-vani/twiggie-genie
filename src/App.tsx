import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import type { AuthSessionResponse, UserProfileDTO } from '../shared/types/auth.ts';
import type {
  CartDTO,
  OrderDTO,
  OrderPreviewResponse,
  RestaurantDiscoveryResponse,
  RestaurantMenuResponse,
} from '../shared/types/commerce.ts';
import type {
  ChatMessageDTO,
  ConversationDTO,
  UserPreferenceMemoryDTO,
} from '../shared/types/chat.ts';
import type { GroupOrderTrackingDTO } from '../shared/types/groupOrder.ts';
import {
  addToCart,
  advanceOrder,
  cancelOrder,
  clearCart,
  fetchCart,
  fetchConversationMessages,
  fetchConversations,
  fetchGroupOrderTracking,
  fetchMemories,
  fetchOrder,
  fetchOrders,
  fetchRestaurantMenu,
  fetchRestaurants,
  isRestaurantConflictError,
  isUnauthorizedError,
  placeOrder,
  previewOrder,
  removeCartItem,
  updateCartItem,
  type RestaurantFilterParams,
} from './api/apiClient.ts';
import { logoutAccount } from './api/authApi.ts';
import { AmbientBackdrop } from './components/AmbientBackdrop.tsx';
import { LoginForm, SignupForm } from './components/AuthForms.tsx';
import { CartDrawer } from './components/CartDrawer.tsx';
import { CartView } from './components/CartView.tsx';
import { ExploreView } from './components/ExploreView.tsx';
import { Footer } from './components/Footer.tsx';
import { GenieChatView } from './components/GenieChatView.tsx';
import { GroupOrderView } from './components/GroupOrderView.tsx';
import { HomePage } from './components/HomePage.tsx';
import { Navbar } from './components/Navbar.tsx';
import { OrdersView } from './components/OrdersView.tsx';
import { ProfileView } from './components/ProfileView.tsx';
import { SafetyReceiptModal } from './components/SafetyReceiptModal.tsx';
import { TrustLabView } from './components/TrustLabView.tsx';
import {
  pathnameFromRoute,
  resolveNavigationTarget,
  routeFromPathname,
  type AppRoute,
} from './utils/routing.ts';

interface ToastBanner {
  id: number;
  kind: 'error' | 'info' | 'success';
  message: string;
}

export default function App() {
  // Strictly in-memory session token (never persisted in localStorage/sessionStorage)
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfileDTO | null>(null);

  const [activeRoute, setActiveRoute] = useState<AppRoute>(() => {
    if (typeof window === 'undefined') return 'home';
    const initial = routeFromPathname(window.location.pathname);
    return resolveNavigationTarget(initial, false).nextRoute;
  });
  const [returnToRoute, setReturnToRoute] = useState<AppRoute | null>(() => {
    if (typeof window === 'undefined') return null;
    const initial = routeFromPathname(window.location.pathname);
    return resolveNavigationTarget(initial, false).returnToRoute;
  });
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [pendingGeniePrompt, setPendingGeniePrompt] = useState<string | null>(null);
  const [pendingGroupJoinCode] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const code = params.get('join');
    return code ? code.trim().toUpperCase() : null;
  });

  // Toast / inline error banners (never window.alert)
  const [toast, setToast] = useState<ToastBanner | null>(null);

  // Commerce & discovery state
  const [cart, setCart] = useState<CartDTO | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [conflictDishId, setConflictDishId] = useState<string | null>(null);
  const [addingDishId, setAddingDishId] = useState<string | null>(null);

  const [exploreFilters, setExploreFilters] = useState<RestaurantFilterParams>({
    city: 'Bengaluru',
  });
  const [discovery, setDiscovery] = useState<RestaurantDiscoveryResponse | null>(null);
  const [discoveryLoading, setDiscoveryLoading] = useState(false);
  const [selectedRestaurantId, setSelectedRestaurantId] = useState<string | null>(null);
  const [restaurantMenu, setRestaurantMenu] = useState<RestaurantMenuResponse | null>(null);
  const [menuLoading, setMenuLoading] = useState(false);

  // Genie chat & memories
  const [conversations, setConversations] = useState<ConversationDTO[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageDTO[]>([]);
  const [memories, setMemories] = useState<UserPreferenceMemoryDTO[]>([]);

  // Safety Receipt & orders
  const [activePreview, setActivePreview] = useState<OrderPreviewResponse | null>(null);
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [placingOrder, setPlacingOrder] = useState(false);

  const [orders, setOrders] = useState<OrderDTO[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<OrderDTO | null>(null);
  const [selectedOrderLoading, setSelectedOrderLoading] = useState(false);
  const [selectedOrderError, setSelectedOrderError] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [selectedGroupTracking, setSelectedGroupTracking] = useState<GroupOrderTrackingDTO | null>(null);
  const [selectedGroupTrackingLoading, setSelectedGroupTrackingLoading] = useState(false);
  const [selectedGroupTrackingError, setSelectedGroupTrackingError] = useState<string | null>(null);
  const [orderLoadSeq, setOrderLoadSeq] = useState(0);
  const [mutatingOrderId, setMutatingOrderId] = useState<string | null>(null);

  const isAuthenticated = Boolean(sessionToken && userProfile);

  function notify(kind: ToastBanner['kind'], message: string) {
    setToast({ id: Date.now(), kind, message });
  }

  function syncUrlPath(route: AppRoute) {
    if (typeof window === 'undefined') return;
    const targetPath = pathnameFromRoute(route);
    if (window.location.pathname !== targetPath) {
      window.history.pushState({ route }, '', targetPath);
    }
  }

  function navigateTo(targetRoute: AppRoute) {
    const resolved = resolveNavigationTarget(targetRoute, isAuthenticated);
    if (resolved.returnToRoute) {
      setReturnToRoute(resolved.returnToRoute);
    } else if (targetRoute !== 'login' && targetRoute !== 'signup') {
      setReturnToRoute(null);
    }
    setActiveRoute(resolved.nextRoute);
    syncUrlPath(resolved.nextRoute);
  }

  function wipeSessionState() {
    setSessionToken(null);
    setUserProfile(null);
    setCart(null);
    setCartOpen(false);
    setConflictDishId(null);
    setDiscovery(null);
    setSelectedRestaurantId(null);
    setRestaurantMenu(null);
    setConversations([]);
    setActiveConversationId(null);
    setMessages([]);
    setMemories([]);
    setActivePreview(null);
    setPreviewModalOpen(false);
    setOrders([]);
    setSelectedOrderId(null);
    setSelectedOrder(null);
    setSelectedOrderLoading(false);
    setSelectedOrderError(null);
    setSelectedGroupId(null);
    setSelectedGroupTracking(null);
    setSelectedGroupTrackingLoading(false);
    setSelectedGroupTrackingError(null);
  }

  function handleExpiredSession() {
    const currentReturn = activeRoute !== 'login' && activeRoute !== 'signup' ? activeRoute : 'genie';
    wipeSessionState();
    setReturnToRoute(currentReturn);
    setAuthNotice('Your session expired or is no longer active. Please sign in again to continue.');
    setActiveRoute('login');
    syncUrlPath('login');
  }

  function handleAuthenticated(session: AuthSessionResponse) {
    setSessionToken(session.token);
    setUserProfile(session.user);
    setAuthNotice(null);
    setExploreFilters((prev) => ({
      ...prev,
      city: session.user.city || 'Bengaluru',
    }));

    const destination = returnToRoute ?? (pendingGeniePrompt ? 'genie' : 'genie');
    setReturnToRoute(null);
    setActiveRoute(destination);
    syncUrlPath(destination);
    notify('success', `Welcome back, ${session.user.name.split(' ')[0]}.`);
  }

  async function handleLogout() {
    const token = sessionToken;
    wipeSessionState();
    setPendingGeniePrompt(null);
    setReturnToRoute(null);
    setAuthNotice(null);
    setActiveRoute('home');
    syncUrlPath('home');
    notify('info', 'Signed out cleanly and cleared local session data.');
    if (token) {
      try {
        await logoutAccount(token);
      } catch {}
    }
  }

  // Browser back/forward button listener
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      const requested = routeFromPathname(window.location.pathname);
      const resolved = resolveNavigationTarget(requested, Boolean(sessionToken && userProfile));
      if (resolved.returnToRoute) setReturnToRoute(resolved.returnToRoute);
      setActiveRoute(resolved.nextRoute);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [sessionToken, userProfile]);

  // Auto-dismiss toast notifications
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 6000);
    return () => window.clearTimeout(timer);
  }, [toast?.id]);

  // Hydrate authenticated user data on login
  useEffect(() => {
    if (!sessionToken || !userProfile) return;

    fetchCart(sessionToken)
      .then(setCart)
      .catch((err) => {
        if (isUnauthorizedError(err)) handleExpiredSession();
      });

    fetchConversations(sessionToken)
      .then((convs) => {
        setConversations(convs);
        if (convs.length > 0 && !activeConversationId) {
          setActiveConversationId(convs[0].id);
        }
      })
      .catch((err) => {
        if (isUnauthorizedError(err)) handleExpiredSession();
      });

    fetchMemories(sessionToken)
      .then(setMemories)
      .catch((err) => {
        if (isUnauthorizedError(err)) handleExpiredSession();
      });

    fetchOrders(sessionToken)
      .then(setOrders)
      .catch((err) => {
        if (isUnauthorizedError(err)) handleExpiredSession();
      });
  }, [sessionToken, userProfile?.userId]);

  // Hydrate active conversation messages (guarded against stale switches & brand-new optimistic turns)
  useEffect(() => {
    if (!sessionToken || !activeConversationId) return;
    let active = true;
    const targetConvId = activeConversationId;
    fetchConversationMessages(sessionToken, targetConvId)
      .then((fetched) => {
        if (!active) return;
        setMessages((prev) => {
          const hasPendingLocal = prev.some(
            (m) => m.id.startsWith('local-u-') && m.conversationId === targetConvId
          );
          if (fetched.length === 0 && hasPendingLocal) {
            return prev;
          }
          return fetched;
        });
      })
      .catch((err) => {
        if (!active) return;
        if (isUnauthorizedError(err)) {
          handleExpiredSession();
          return;
        }
        setMessages([]);
      });
    return () => {
      active = false;
    };
  }, [sessionToken, activeConversationId]);

  // Hydrate restaurant discovery whenever authenticated filters change
  useEffect(() => {
    if (!sessionToken) return;
    let active = true;
    setDiscoveryLoading(true);
    fetchRestaurants(sessionToken, exploreFilters)
      .then((res) => {
        if (active) setDiscovery(res);
      })
      .catch((err) => {
        if (!active) return;
        if (isUnauthorizedError(err)) {
          handleExpiredSession();
          return;
        }
        setDiscovery(null);
      })
      .finally(() => {
        if (active) setDiscoveryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    sessionToken,
    exploreFilters.city,
    exploreFilters.cuisine,
    exploreFilters.query,
    exploreFilters.maxPrice,
    exploreFilters.minRating,
    exploreFilters.maxEta,
    exploreFilters.openOnly,
    userProfile?.diet,
    userProfile?.allergens.join(','),
  ]);

  // Hydrate selected restaurant menu
  useEffect(() => {
    if (!sessionToken || !selectedRestaurantId) {
      setRestaurantMenu(null);
      return;
    }
    let active = true;
    setMenuLoading(true);
    fetchRestaurantMenu(sessionToken, selectedRestaurantId)
      .then((menu) => {
        if (active) setRestaurantMenu(menu);
      })
      .catch((err) => {
        if (!active) return;
        if (isUnauthorizedError(err)) {
          handleExpiredSession();
          return;
        }
        setRestaurantMenu(null);
      })
      .finally(() => {
        if (active) setMenuLoading(false);
      });
    return () => {
      active = false;
    };
  }, [sessionToken, selectedRestaurantId, userProfile?.diet, userProfile?.allergens.join(',')]);

  // Hydrate selected individual order details (with clear error state, never infinite loading)
  useEffect(() => {
    if (!sessionToken || !selectedOrderId || selectedGroupId) {
      if (!selectedOrderId) {
        setSelectedOrder(null);
        setSelectedOrderError(null);
        setSelectedOrderLoading(false);
      }
      return;
    }
    let active = true;
    setSelectedOrderLoading(true);
    setSelectedOrderError(null);
    fetchOrder(sessionToken, selectedOrderId)
      .then((order) => {
        if (active) {
          setSelectedOrder(order);
          setSelectedOrderError(null);
        }
      })
      .catch((err) => {
        if (!active) return;
        if (isUnauthorizedError(err)) {
          handleExpiredSession();
          return;
        }
        setSelectedOrder(null);
        setSelectedOrderError(
          err instanceof Error
            ? err.message
            : 'Unable to load this order. It may belong to another account or no longer exist.'
        );
      })
      .finally(() => {
        if (active) setSelectedOrderLoading(false);
      });
    return () => {
      active = false;
    };
  }, [sessionToken, selectedOrderId, selectedGroupId, orderLoadSeq]);

  // Hydrate authorized group order tracking when opened from a Group Order room
  useEffect(() => {
    if (!sessionToken || !selectedGroupId) {
      setSelectedGroupTracking(null);
      setSelectedGroupTrackingError(null);
      setSelectedGroupTrackingLoading(false);
      return;
    }
    let active = true;
    setSelectedGroupTrackingLoading(true);
    setSelectedGroupTrackingError(null);
    fetchGroupOrderTracking(sessionToken, selectedGroupId)
      .then((tracking) => {
        if (active) {
          setSelectedGroupTracking(tracking);
          setSelectedGroupTrackingError(null);
        }
      })
      .catch((err) => {
        if (!active) return;
        if (isUnauthorizedError(err)) {
          handleExpiredSession();
          return;
        }
        setSelectedGroupTracking(null);
        setSelectedGroupTrackingError(
          err instanceof Error
            ? err.message
            : 'Unable to load tracking details for this group order.'
        );
      })
      .finally(() => {
        if (active) setSelectedGroupTrackingLoading(false);
      });
    return () => {
      active = false;
    };
  }, [sessionToken, selectedGroupId, orderLoadSeq]);

  function handleStartGenieWithPrompt(prompt: string) {
    setPendingGeniePrompt(prompt);
    if (!isAuthenticated) {
      setReturnToRoute('genie');
      setAuthNotice('Sign in or create an account so Genie can apply your safety profile.');
      setActiveRoute('login');
      syncUrlPath('login');
      return;
    }
    setActiveRoute('genie');
    syncUrlPath('genie');
  }

  async function handleViewMenuByName(restaurantName: string) {
    const normalized = restaurantName.trim().toLowerCase();
    if (!normalized) return;

    const existing = discovery?.restaurants.find(
      (r) =>
        r.name.toLowerCase() === normalized ||
        r.name.toLowerCase().includes(normalized) ||
        normalized.includes(r.name.toLowerCase())
    );
    if (existing) {
      setSelectedRestaurantId(existing.id);
      navigateTo('explore');
      return;
    }

    if (sessionToken) {
      try {
        const res = await fetchRestaurants(sessionToken, {
          city: userProfile?.city ?? exploreFilters.city,
          query: restaurantName.trim(),
        });
        const match =
          res.restaurants.find((r) => r.name.toLowerCase() === normalized) ??
          res.restaurants[0];
        if (match) {
          setSelectedRestaurantId(match.id);
          navigateTo('explore');
          return;
        }
      } catch (err) {
        if (isUnauthorizedError(err)) {
          handleExpiredSession();
          return;
        }
      }
    }

    setExploreFilters((prev) => ({
      ...prev,
      city: userProfile?.city ?? prev.city,
      query: restaurantName.trim(),
    }));
    setSelectedRestaurantId(null);
    navigateTo('explore');
  }

  async function handleAddToCart(dishId: string, replaceCart = false) {
    if (!sessionToken) {
      setReturnToRoute('explore');
      setActiveRoute('login');
      syncUrlPath('login');
      return;
    }
    setAddingDishId(dishId);
    try {
      const updated = await addToCart(sessionToken, dishId, 1, { replaceCart });
      setCart(updated);
      setConflictDishId(null);
      setCartOpen(true);
      notify('success', 'Added dish to your verified cart.');
    } catch (err) {
      if (isUnauthorizedError(err)) {
        handleExpiredSession();
        return;
      }
      if (isRestaurantConflictError(err)) {
        setConflictDishId(dishId);
        return;
      }
      notify('error', err instanceof Error ? err.message : 'Unable to add dish to cart.');
    } finally {
      setAddingDishId(null);
    }
  }

  async function handleUpdateQuantity(dishId: string, quantity: number) {
    if (!sessionToken) return;
    try {
      const updated =
        quantity <= 0
          ? await removeCartItem(sessionToken, dishId)
          : await updateCartItem(sessionToken, dishId, quantity);
      setCart(updated);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        handleExpiredSession();
        return;
      }
      notify('error', err instanceof Error ? err.message : 'Could not update cart quantity.');
    }
  }

  async function handleRemoveItem(dishId: string) {
    if (!sessionToken) return;
    try {
      const updated = await removeCartItem(sessionToken, dishId);
      setCart(updated);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        handleExpiredSession();
        return;
      }
      notify('error', err instanceof Error ? err.message : 'Could not remove item.');
    }
  }

  async function handleClearCart() {
    if (!sessionToken) return;
    try {
      const updated = await clearCart(sessionToken);
      setCart(updated);
      notify('info', 'Cart cleared.');
    } catch (err) {
      if (isUnauthorizedError(err)) {
        handleExpiredSession();
        return;
      }
      notify('error', err instanceof Error ? err.message : 'Could not clear cart.');
    }
  }

  async function handlePreviewOrder() {
    if (!sessionToken) return;
    setPreviewLoading(true);
    try {
      const preview = await previewOrder(sessionToken);
      setActivePreview(preview);
      setPreviewModalOpen(true);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        handleExpiredSession();
        return;
      }
      notify('error', err instanceof Error ? err.message : 'Could not generate Safety Receipt.');
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleConfirmOrder(confirmationId: string, acknowledge: boolean) {
    if (!sessionToken) return;
    setPlacingOrder(true);
    try {
      const created = await placeOrder(sessionToken, confirmationId, acknowledge);
      setPreviewModalOpen(false);
      setActivePreview(null);

      const [freshCart, freshOrders] = await Promise.all([
        fetchCart(sessionToken),
        fetchOrders(sessionToken),
      ]);
      setCart(freshCart);
      setOrders(freshOrders);
      setSelectedOrderId(created.orderId);
      setSelectedOrder(created);
      setActiveRoute('orders');
      syncUrlPath('orders');
      notify('success', `Order placed at ${created.restaurantName}.`);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        handleExpiredSession();
        return;
      }
      notify('error', err instanceof Error ? err.message : 'Unable to place order.');
    } finally {
      setPlacingOrder(false);
    }
  }

  async function handleAdvanceOrder(orderId: string) {
    if (!sessionToken) return;
    setMutatingOrderId(orderId);
    try {
      const updated = await advanceOrder(sessionToken, orderId);
      setSelectedOrder(updated);
      setOrders((prev) => prev.map((o) => (o.orderId === updated.orderId ? updated : o)));
      if (selectedGroupId && selectedGroupTracking?.orderId === updated.orderId) {
        try {
          const freshTracking = await fetchGroupOrderTracking(sessionToken, selectedGroupId);
          setSelectedGroupTracking(freshTracking);
        } catch {}
      }
      notify('success', `Order moved to ${updated.status.replace(/_/g, ' ')}.`);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        handleExpiredSession();
        return;
      }
      notify('error', err instanceof Error ? err.message : 'Could not advance order status.');
    } finally {
      setMutatingOrderId(null);
    }
  }

  async function handleCancelOrder(orderId: string) {
    if (!sessionToken) return;
    setMutatingOrderId(orderId);
    try {
      const updated = await cancelOrder(sessionToken, orderId);
      setSelectedOrder(updated);
      setOrders((prev) => prev.map((o) => (o.orderId === updated.orderId ? updated : o)));
      if (selectedGroupId && selectedGroupTracking?.orderId === updated.orderId) {
        try {
          const freshTracking = await fetchGroupOrderTracking(sessionToken, selectedGroupId);
          setSelectedGroupTracking(freshTracking);
        } catch {}
      }
      notify('info', 'Order cancelled.');
    } catch (err) {
      if (isUnauthorizedError(err)) {
        handleExpiredSession();
        return;
      }
      notify('error', err instanceof Error ? err.message : 'Could not cancel order.');
    } finally {
      setMutatingOrderId(null);
    }
  }

  return (
    <div className="relative z-0 min-h-screen flex flex-col overflow-x-clip text-[#251234] selection:bg-[#f0abfc]/60 selection:text-[#251234]">
      <AmbientBackdrop />
      <Navbar
        activeRoute={activeRoute}
        isAuthenticated={isAuthenticated}
        userProfile={userProfile}
        cartCount={cart?.itemCount ?? 0}
        onNavigate={navigateTo}
        onOpenCartDrawer={() => setCartOpen(true)}
        onLogout={() => void handleLogout()}
      />

      {/* Non-blocking Inline Toast Banner (replaces window.alert) */}
      {toast && (
        <div className="mx-auto w-full max-w-7xl px-4 sm:px-6 pt-4">
          <div
            role={toast.kind === 'error' ? 'alert' : 'status'}
            className={`rounded-2xl border px-4 py-3 text-sm flex items-center justify-between gap-3 shadow-sm backdrop-blur-md ${
              toast.kind === 'error'
                ? 'border-rose-200 bg-rose-50/95 text-rose-900'
                : toast.kind === 'success'
                  ? 'border-emerald-200 bg-emerald-50/95 text-emerald-900'
                  : 'border-[#e3d2ec] bg-white/90 text-[#2c1e35]'
            }`}
          >
            <div className="flex items-center gap-2.5">
              {toast.kind === 'error' ? (
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-700" />
              ) : toast.kind === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              ) : (
                <Info className="h-4 w-4 shrink-0 text-[#6b3fa0]" />
              )}
              <span>{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              aria-label="Dismiss notification"
              className="p-1 opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      <main className="flex-1 mx-auto w-full max-w-[1400px] px-3 sm:px-6 py-6 sm:py-8 min-w-0">
        {activeRoute === 'home' && (
          <HomePage
            isAuthenticated={isAuthenticated}
            userProfile={userProfile}
            personalizedRestaurants={discovery?.restaurants ?? []}
            onStartGenieWithPrompt={handleStartGenieWithPrompt}
            onNavigate={navigateTo}
            onSelectRestaurant={(restaurantId) => {
              setSelectedRestaurantId(restaurantId);
              navigateTo('explore');
            }}
          />
        )}

        {activeRoute === 'login' && (
          <LoginForm
            returnToRoute={returnToRoute}
            noticeMessage={authNotice}
            onSuccess={handleAuthenticated}
            onSwitchToSignup={() => navigateTo('signup')}
          />
        )}

        {activeRoute === 'signup' && (
          <SignupForm
            returnToRoute={returnToRoute}
            onSuccess={handleAuthenticated}
            onSwitchToLogin={() => navigateTo('login')}
          />
        )}

        {activeRoute === 'explore' && (
          <ExploreView
            isAuthenticated={isAuthenticated}
            filters={exploreFilters}
            discovery={discovery}
            discoveryLoading={discoveryLoading}
            selectedRestaurantId={selectedRestaurantId}
            restaurantMenu={restaurantMenu}
            menuLoading={menuLoading}
            addingDishId={addingDishId}
            onFiltersChange={setExploreFilters}
            onSelectRestaurant={setSelectedRestaurantId}
            onAddToCart={(dishId) => void handleAddToCart(dishId, false)}
            onAskGenieAboutRestaurant={(restaurantName) =>
              handleStartGenieWithPrompt(`Inspect dishes and recommendations from ${restaurantName}`)
            }
            onGoLogin={() => {
              setReturnToRoute('explore');
              navigateTo('login');
            }}
            onGoSignup={() => {
              setReturnToRoute('explore');
              navigateTo('signup');
            }}
          />
        )}

        {activeRoute === 'genie' && sessionToken && userProfile && (
          <GenieChatView
            token={sessionToken}
            userProfile={userProfile}
            conversations={conversations}
            activeConversationId={activeConversationId}
            messages={messages}
            memories={memories}
            cart={cart}
            initialPrompt={pendingGeniePrompt}
            onConsumeInitialPrompt={() => setPendingGeniePrompt(null)}
            onConversationsChange={setConversations}
            onActiveConversationChange={setActiveConversationId}
            onMessagesChange={setMessages}
            onMemoriesChange={setMemories}
            onCartUpdated={setCart}
            onPreviewReceived={(preview) => {
              setActivePreview(preview);
              setPreviewModalOpen(true);
            }}
            onOrderCreated={(order) => {
              setOrders((prev) => [order, ...prev.filter((o) => o.orderId !== order.orderId)]);
              setSelectedOrderId(order.orderId);
              setSelectedOrder(order);
            }}
            onPreviewOrderClick={() => void handlePreviewOrder()}
            onUnauthorized={handleExpiredSession}
            onNotify={notify}
            onViewMenu={(restaurantName) => void handleViewMenuByName(restaurantName)}
          />
        )}

        {activeRoute === 'cart' && sessionToken && (
          <CartView
            cart={cart}
            previewLoading={previewLoading}
            onUpdateQuantity={(dishId, qty) => void handleUpdateQuantity(dishId, qty)}
            onRemoveItem={(dishId) => void handleRemoveItem(dishId)}
            onClearCart={() => void handleClearCart()}
            onPreviewOrder={() => void handlePreviewOrder()}
            onGoExplore={() => navigateTo('explore')}
            onGoGenie={() => navigateTo('genie')}
          />
        )}

        {activeRoute === 'groups' && sessionToken && userProfile && (
          <GroupOrderView
            token={sessionToken}
            userProfile={userProfile}
            initialJoinCode={pendingGroupJoinCode}
            onOrderCreated={(orderId, groupId) => {
              if (groupId) {
                setSelectedGroupId(groupId);
                setSelectedOrderId(null);
                setSelectedOrder(null);
                setSelectedOrderError(null);
              } else {
                setSelectedGroupId(null);
                setSelectedGroupTracking(null);
                setSelectedOrderId(orderId);
              }
              void fetchOrders(sessionToken)
                .then((list) => {
                  setOrders(list);
                  if (!groupId) {
                    const found = list.find((o) => o.orderId === orderId);
                    if (found) setSelectedOrder(found);
                  }
                })
                .catch(() => {});
              navigateTo('orders');
            }}
            onUnauthorized={() => {
              wipeSessionState();
              setAuthNotice('Your session expired. Please sign in again.');
              navigateTo('login');
            }}
            onNotify={notify}
          />
        )}

        {activeRoute === 'orders' && sessionToken && (
          <OrdersView
            orders={orders}
            selectedOrderId={selectedOrderId}
            selectedOrder={selectedOrder}
            selectedOrderLoading={selectedOrderLoading}
            selectedOrderError={selectedOrderError}
            selectedGroupTracking={selectedGroupTracking}
            selectedGroupTrackingLoading={selectedGroupTrackingLoading}
            selectedGroupTrackingError={selectedGroupTrackingError}
            mutatingOrderId={mutatingOrderId}
            onSelectOrder={(orderId) => {
              setSelectedGroupId(null);
              setSelectedGroupTracking(null);
              setSelectedGroupTrackingError(null);
              setSelectedOrderId(orderId);
            }}
            onClearGroupTracking={() => {
              setSelectedGroupId(null);
              setSelectedGroupTracking(null);
              setSelectedGroupTrackingError(null);
            }}
            onRetryOrderLoad={() => setOrderLoadSeq((n) => n + 1)}
            onAdvanceOrder={(orderId) => void handleAdvanceOrder(orderId)}
            onCancelOrder={(orderId) => void handleCancelOrder(orderId)}
          />
        )}

        {activeRoute === 'profile' && sessionToken && userProfile && (
          <ProfileView
            token={sessionToken}
            initialProfile={userProfile}
            memories={memories}
            conversations={conversations}
            onProfileUpdated={setUserProfile}
            onMemoriesUpdated={setMemories}
            onOpenConversation={(convId) => {
              setActiveConversationId(convId);
              navigateTo('genie');
            }}
            onUnauthorized={handleExpiredSession}
          />
        )}

        {activeRoute === 'trust-lab' && (
          <TrustLabView
            isAuthenticated={isAuthenticated}
            userProfile={userProfile}
            cart={cart}
            discovery={discovery}
            onGoExplore={() => navigateTo('explore')}
            onGoGenie={() => navigateTo('genie')}
          />
        )}
      </main>

      <Footer isAuthenticated={isAuthenticated} onNavigate={navigateTo} />

      <CartDrawer
        open={cartOpen}
        cart={cart}
        onClose={() => setCartOpen(false)}
        onUpdateQuantity={(dishId, qty) => void handleUpdateQuantity(dishId, qty)}
        onClearCart={() => void handleClearCart()}
        onPreviewOrder={() => void handlePreviewOrder()}
        onOpenFullCartPage={() => {
          setCartOpen(false);
          navigateTo('cart');
        }}
      />

      <SafetyReceiptModal
        open={previewModalOpen}
        preview={activePreview}
        placingOrder={placingOrder}
        onClose={() => setPreviewModalOpen(false)}
        onConfirmOrder={(confirmationId, acknowledge) =>
          void handleConfirmOrder(confirmationId, acknowledge)
        }
      />

      {/* Single-Restaurant Cart Conflict Modal */}
      {conflictDishId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#21132b]/50 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Replace existing cart confirmation"
        >
          <div className="w-full max-w-md rounded-3xl tg-glass-strong p-6 space-y-4">
            <h2 className="text-lg font-bold text-[#2c1e35]">Replace Active Cart?</h2>
            <p className="text-sm text-[#5f4f6b] leading-relaxed">
              Your cart currently holds items from{' '}
              <strong className="text-[#2c1e35]">
                {cart?.restaurant?.name ?? 'another restaurant'}
              </strong>
              . Twiggy Genie enforces single-restaurant carts for accurate ETA and Safety Receipts.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConflictDishId(null)}
                className="rounded-xl border border-[#dfcfe7] bg-white px-4 py-2 text-xs font-semibold text-[#5f4f6b] cursor-pointer"
              >
                Keep Current Cart
              </button>
              <button
                type="button"
                onClick={() => void handleAddToCart(conflictDishId, true)}
                className="rounded-xl bg-gradient-to-r from-[#3a2449] to-[#8c4b6e] px-4 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                Replace Cart & Add Dish
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
