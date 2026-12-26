import crypto from 'node:crypto';
import type { SupportedDiet } from '../../shared/types/auth.ts';
import type { OrderDTO, SafetyReceiptItem } from '../../shared/types/commerce.ts';
import type {
  AddGroupCartItemPayload,
  CreateGroupOrderPayload,
  GroupCartItemDTO,
  GroupOrderPreviewResponse,
  GroupOrderSessionDTO,
  GroupOrderStatus,
  GroupOrderSummaryDTO,
  GroupOrderTrackingDTO,
  PlaceGroupOrderPayload,
} from '../../shared/types/groupOrder.ts';
import type { PolicyDishInput, PolicyRestaurantInput } from '../../shared/types/policy.ts';
import {
  CommerceConflictError,
  CommerceForbiddenError,
  CommerceNotFoundError,
  CommercePolicyRejectedError,
  CommerceValidationError,
} from '../../backend/commerce/errors.ts';
import {
  buildGroupMemberDTO,
  evaluateGroupDishEligibility,
  evaluateGroupOrderPolicy,
  type GroupMemberPolicyProfile,
} from '../../backend/commerce/groupPolicy.ts';
import {
  DEFAULT_GROUP_EXPIRY_MINUTES,
  generateGroupJoinCode,
  GROUP_CONFIRMATION_TTL_MS,
  normalizeJoinCode,
  type GroupOrderStore,
} from '../../backend/commerce/groupStore.ts';
import {
  computeCartSnapshotHash,
  generateConfirmationId,
} from '../../backend/commerce/orderSimulator.ts';
import { buildSafetyReceipt } from '../../backend/commerce/safetyReceipt.ts';
import type { InMemoryAuthStore } from './inMemoryAuthStore.ts';
import type { InMemoryCommerceStore } from './inMemoryCommerceStore.ts';

interface GroupSessionRecord {
  id: string;
  joinCode: string;
  ownerUserId: string;
  restaurantId: string;
  title: string;
  status: GroupOrderStatus;
  orderId: string | null;
  expiresAt: Date;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface GroupMemberRecord {
  id: string;
  groupId: string;
  userId: string;
  role: 'owner' | 'participant';
  joinedAt: Date;
}

interface GroupItemRecord {
  id: string;
  groupId: string;
  dishId: string;
  addedByUserId: string;
  quantity: number;
  createdAt: Date;
  updatedAt: Date;
}

interface GroupConfirmationRecord {
  id: string;
  groupId: string;
  ownerUserId: string;
  cartSnapshotHash: string;
  itemsSnapshot: SafetyReceiptItem[];
  subtotalAmount: number;
  totalAmount: number;
  estimatedEtaMinutes: number;
  requiresAcknowledgement: boolean;
  safetyReceipt: ReturnType<typeof buildSafetyReceipt>;
  expiresAt: Date;
  consumedAt: Date | null;
  invalidatedAt: Date | null;
  createdAt: Date;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class InMemoryGroupOrderStore implements GroupOrderStore {
  private readonly sessions = new Map<string, GroupSessionRecord>();
  private readonly members: GroupMemberRecord[] = [];
  private readonly items: GroupItemRecord[] = [];
  private readonly confirmations = new Map<string, GroupConfirmationRecord>();
  private readonly restaurantMap: Map<string, PolicyRestaurantInput>;
  private readonly dishMap: Map<string, PolicyDishInput>;
  private readonly authStore: InMemoryAuthStore;
  private readonly commerceStore?: InMemoryCommerceStore;
  private readonly nowFn: () => Date;
  private mutex: Promise<void> = Promise.resolve();

  constructor(
    authStore: InMemoryAuthStore,
    restaurants: PolicyRestaurantInput[],
    dishes: PolicyDishInput[],
    options: { commerceStore?: InMemoryCommerceStore; nowFn?: () => Date } = {}
  ) {
    this.authStore = authStore;
    this.restaurantMap = new Map(restaurants.map((r) => [r.id, { ...r }]));
    this.dishMap = new Map(dishes.map((d) => [d.id, { ...d, allergens: [...(d.allergens ?? [])] }]));
    this.commerceStore = options.commerceStore;
    this.nowFn = options.nowFn ?? (() => new Date());
  }

  private async runLocked<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.mutex;
    this.mutex = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private assertUuid(raw: string, label: string): string {
    if (typeof raw !== 'string' || !UUID_REGEX.test(raw.trim())) {
      throw new CommerceValidationError(`Invalid ${label} format.`, 'INVALID_UUID');
    }
    return raw.trim();
  }

  private validateQty(raw: number, allowZero = false): number {
    if (typeof raw !== 'number' || !Number.isInteger(raw)) {
      throw new CommerceValidationError('quantity must be an integer.', 'INVALID_QUANTITY');
    }
    const min = allowZero ? 0 : 1;
    if (raw < min || raw > 20) {
      throw new CommerceValidationError(`quantity must be between ${min} and 20.`, 'INVALID_QUANTITY');
    }
    return raw;
  }

  private isExpired(session: GroupSessionRecord, now: Date): boolean {
    return (
      (session.status === 'OPEN' || session.status === 'PREVIEWED') &&
      session.expiresAt.getTime() <= now.getTime()
    );
  }

  private invalidateConfirmations(groupId: string, now: Date): void {
    for (const conf of this.confirmations.values()) {
      if (conf.groupId === groupId && !conf.consumedAt && !conf.invalidatedAt) {
        conf.invalidatedAt = now;
      }
    }
    const session = this.sessions.get(groupId);
    if (session && session.status === 'PREVIEWED') {
      session.status = 'OPEN';
      session.updatedAt = now;
    }
  }

  private async getMemberProfiles(groupId: string): Promise<GroupMemberPolicyProfile[]> {
    const memberRecords = this.members
      .filter((m) => m.groupId === groupId)
      .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime());

    const profiles: GroupMemberPolicyProfile[] = [];
    for (const rec of memberRecords) {
      const profile = await this.authStore.getProfile(rec.userId);
      profiles.push({
        userId: profile.userId,
        name: profile.name,
        role: rec.role,
        diet: profile.diet,
        allergens: [...profile.allergens],
        city: profile.city,
        lat: profile.lat,
        lng: profile.lng,
        defaultBudget: profile.defaultBudget,
      });
    }
    return profiles;
  }

  private async hydrate(groupId: string, callerUserId: string): Promise<GroupOrderSessionDTO> {
    const session = this.sessions.get(groupId);
    if (!session) {
      throw new CommerceNotFoundError('Group order session not found.', 'GROUP_NOT_FOUND');
    }
    const memberRecs = this.members
      .filter((m) => m.groupId === groupId)
      .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime());
    const caller = memberRecs.find((m) => m.userId === callerUserId);
    if (!caller) {
      throw new CommerceForbiddenError('Only group members can view this group order.', 'NOT_GROUP_MEMBER');
    }
    const now = this.nowFn();
    if (this.isExpired(session, now)) {
      session.status = 'EXPIRED';
      session.updatedAt = now;
    }
    const restaurant = this.restaurantMap.get(session.restaurantId);
    if (!restaurant) {
      throw new CommerceNotFoundError('Group restaurant not found.', 'RESTAURANT_NOT_FOUND');
    }
    const memberProfiles = await this.getMemberProfiles(groupId);
    const profileById = new Map(memberProfiles.map((p) => [p.userId, p]));
    const rawItems = this.items.filter((i) => i.groupId === groupId);

    const evaluation = evaluateGroupOrderPolicy({
      members: memberProfiles,
      restaurant,
      items: rawItems.map((i) => ({
        itemId: i.id,
        dish: this.dishMap.get(i.dishId)!,
        quantity: i.quantity,
        addedByUserId: i.addedByUserId,
        addedByName: profileById.get(i.addedByUserId)?.name ?? 'Participant',
      })),
    });

    const dtoItems: GroupCartItemDTO[] = rawItems.map((i) => {
      const dish = this.dishMap.get(i.dishId)!;
      const ev = evaluation.itemEvaluations.get(i.id);
      return {
        id: i.id,
        dishId: dish.id,
        dishName: dish.name,
        restaurantId: dish.restaurant_id,
        vegType: dish.veg_type as 'veg' | 'egg' | 'nonveg',
        jainFriendly: dish.jain_friendly,
        spiceLevel: dish.spice_level,
        allergens: [...(dish.allergens ?? [])],
        unitPrice: dish.price,
        quantity: i.quantity,
        lineTotal: dish.price * i.quantity,
        prepMinutes: dish.prep_minutes,
        addedByUserId: i.addedByUserId,
        addedByName: profileById.get(i.addedByUserId)?.name ?? 'Participant',
        updatedAt: i.updatedAt.toISOString(),
        eligible: ev?.eligible ?? true,
        violations: ev?.violations ?? [],
      };
    });

    const ownerProfile = profileById.get(session.ownerUserId);

    return {
      id: session.id,
      joinCode: session.joinCode,
      title: session.title,
      status: session.status,
      ownerUserId: session.ownerUserId,
      ownerName: ownerProfile?.name ?? 'Group Owner',
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        rating: restaurant.rating,
        openHours: restaurant.open_hours,
        isOpen: restaurant.is_open,
        hasSuspiciousContent: evaluation.summary.suspiciousRestaurantContent,
      },
      currentUserRole: caller.role,
      orderId: session.orderId,
      memberCount: memberRecs.length,
      itemCount: dtoItems.reduce((sum, x) => sum + x.quantity, 0),
      subtotal: evaluation.summary.totalAmount,
      members: memberRecs.map((m, idx) =>
        buildGroupMemberDTO(memberProfiles[idx], m.joinedAt.toISOString())
      ),
      items: dtoItems,
      safetySummary: evaluation.summary,
      expiresAt: session.expiresAt.toISOString(),
      closedAt: session.closedAt ? session.closedAt.toISOString() : null,
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString(),
    };
  }

  /** Helper for unit tests simulating restaurant closing mid-session */
  setRestaurantOpen(restaurantId: string, isOpen: boolean): void {
    const rest = this.restaurantMap.get(restaurantId);
    if (rest) rest.is_open = isOpen;
  }

  /** Helper for unit tests simulating expired session */
  forceExpire(groupId: string): void {
    const session = this.sessions.get(groupId);
    if (session) session.expiresAt = new Date(this.nowFn().getTime() - 60_000);
  }

  async createGroup(userId: string, payload: CreateGroupOrderPayload): Promise<GroupOrderSessionDTO> {
    return this.runLocked(async () => {
      const restaurantId = (payload.restaurantId ?? payload.restaurant_id ?? '').trim().toUpperCase();
      if (!restaurantId) {
        throw new CommerceValidationError('restaurantId is required.', 'MISSING_RESTAURANT_ID');
      }
      const rest = this.restaurantMap.get(restaurantId);
      if (!rest) {
        throw new CommerceNotFoundError(`Restaurant "${restaurantId}" not found.`, 'RESTAURANT_NOT_FOUND');
      }
      if (!rest.is_open) {
        throw new CommercePolicyRejectedError(
          `Restaurant "${rest.name}" (${rest.id}) is currently closed.`,
          'RESTAURANT_CLOSED'
        );
      }
      await this.authStore.getProfile(userId);
      const now = this.nowFn();
      const expiryMinutes =
        typeof payload.expiresInMinutes === 'number' &&
        Number.isFinite(payload.expiresInMinutes) &&
        payload.expiresInMinutes >= 15 &&
        payload.expiresInMinutes <= 1440
          ? Math.round(payload.expiresInMinutes)
          : DEFAULT_GROUP_EXPIRY_MINUTES;

      let joinCode = generateGroupJoinCode(8);
      while (Array.from(this.sessions.values()).some((s) => s.joinCode === joinCode)) {
        joinCode = generateGroupJoinCode(8);
      }

      const id = crypto.randomUUID();
      this.sessions.set(id, {
        id,
        joinCode,
        ownerUserId: userId,
        restaurantId,
        title: (payload.title ?? 'Group Order').trim().slice(0, 120) || 'Group Order',
        status: 'OPEN',
        orderId: null,
        expiresAt: new Date(now.getTime() + expiryMinutes * 60 * 1000),
        closedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      this.members.push({
        id: crypto.randomUUID(),
        groupId: id,
        userId,
        role: 'owner',
        joinedAt: now,
      });
      return this.hydrate(id, userId);
    });
  }

  async listUserGroups(userId: string): Promise<GroupOrderSummaryDTO[]> {
    const now = this.nowFn();
    const myMemberships = this.members.filter((m) => m.userId === userId);
    const out: GroupOrderSummaryDTO[] = [];
    for (const mem of myMemberships) {
      const s = this.sessions.get(mem.groupId);
      if (!s) continue;
      if (this.isExpired(s, now)) s.status = 'EXPIRED';
      const rest = this.restaurantMap.get(s.restaurantId)!;
      const owner = await this.authStore.getProfile(s.ownerUserId);
      const groupItems = this.items.filter((i) => i.groupId === s.id);
      out.push({
        id: s.id,
        joinCode: s.joinCode,
        title: s.title,
        status: s.status,
        ownerUserId: s.ownerUserId,
        ownerName: owner.name,
        currentUserRole: mem.role,
        restaurantId: rest.id,
        restaurantName: rest.name,
        restaurantCity: rest.city,
        restaurantIsOpen: rest.is_open,
        memberCount: this.members.filter((m) => m.groupId === s.id).length,
        itemCount: groupItems.reduce((sum, i) => sum + i.quantity, 0),
        subtotal: groupItems.reduce((sum, i) => sum + i.quantity * (this.dishMap.get(i.dishId)?.price ?? 0), 0),
        orderId: s.orderId,
        expiresAt: s.expiresAt.toISOString(),
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      });
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async joinGroup(userId: string, rawJoinCode: string): Promise<GroupOrderSessionDTO> {
    return this.runLocked(async () => {
      const joinCode = normalizeJoinCode(rawJoinCode);
      const session = Array.from(this.sessions.values()).find((s) => s.joinCode === joinCode);
      if (!session) {
        throw new CommerceNotFoundError('Invalid or unknown group join code.', 'GROUP_NOT_FOUND');
      }
      const now = this.nowFn();
      if (this.isExpired(session, now)) {
        session.status = 'EXPIRED';
        throw new CommerceConflictError('This group order session has expired.', 'GROUP_EXPIRED');
      }
      if (session.status === 'CLOSED' || session.status === 'ORDERED') {
        throw new CommerceConflictError(
          `This group order is already ${session.status.toLowerCase()} and cannot accept new members.`,
          'GROUP_NOT_OPEN'
        );
      }
      if (this.members.some((m) => m.groupId === session.id && m.userId === userId)) {
        throw new CommerceConflictError('You are already a member of this group order.', 'ALREADY_GROUP_MEMBER');
      }
      await this.authStore.getProfile(userId);
      this.members.push({
        id: crypto.randomUUID(),
        groupId: session.id,
        userId,
        role: 'participant',
        joinedAt: now,
      });
      this.invalidateConfirmations(session.id, now);
      return this.hydrate(session.id, userId);
    });
  }

  async getGroup(userId: string, rawGroupId: string): Promise<GroupOrderSessionDTO> {
    const groupId = this.assertUuid(rawGroupId, 'groupId');
    return this.hydrate(groupId, userId);
  }

  async addGroupItem(
    userId: string,
    rawGroupId: string,
    payload: AddGroupCartItemPayload
  ): Promise<GroupOrderSessionDTO> {
    return this.runLocked(async () => {
      const groupId = this.assertUuid(rawGroupId, 'groupId');
      const dishId = (payload.dishId ?? payload.dish_id ?? '').trim().toUpperCase();
      if (!dishId) throw new CommerceValidationError('dishId is required.', 'MISSING_DISH_ID');
      const quantity = this.validateQty(payload.quantity, false);
      const session = this.sessions.get(groupId);
      if (!session) throw new CommerceNotFoundError('Group order session not found.', 'GROUP_NOT_FOUND');
      const now = this.nowFn();
      if (this.isExpired(session, now)) {
        session.status = 'EXPIRED';
        throw new CommerceConflictError('This group order session has expired.', 'GROUP_EXPIRED');
      }
      if (session.status !== 'OPEN' && session.status !== 'PREVIEWED') {
        throw new CommerceConflictError(`Cannot modify items while group status is ${session.status}.`, 'GROUP_NOT_OPEN');
      }
      if (!this.members.some((m) => m.groupId === groupId && m.userId === userId)) {
        throw new CommerceForbiddenError('Only group members can add items.', 'NOT_GROUP_MEMBER');
      }
      const rest = this.restaurantMap.get(session.restaurantId)!;
      if (!rest.is_open) {
        throw new CommercePolicyRejectedError('Group restaurant is currently closed.', 'RESTAURANT_CLOSED');
      }
      const dish = this.dishMap.get(dishId);
      if (!dish) throw new CommerceNotFoundError(`Dish "${dishId}" not found.`, 'DISH_NOT_FOUND');
      if (dish.restaurant_id !== session.restaurantId) {
        throw new CommerceConflictError(
          `Dish "${dishId}" belongs to restaurant ${dish.restaurant_id}, not group restaurant ${session.restaurantId}.`,
          'GROUP_RESTAURANT_MISMATCH'
        );
      }
      const memberProfiles = await this.getMemberProfiles(groupId);
      const check = evaluateGroupDishEligibility(memberProfiles, rest, dish);
      if (!check.eligible) {
        throw new CommercePolicyRejectedError(
          check.violations.map((v) => v.message).join(' '),
          check.violations[0]?.code ?? 'GROUP_POLICY_VIOLATION',
          { violations: check.violations }
        );
      }

      const existing = this.items.find(
        (i) => i.groupId === groupId && i.dishId === dishId && i.addedByUserId === userId
      );
      if (existing) {
        if (existing.quantity + quantity > 20) {
          throw new CommerceValidationError('Maximum quantity per dish per participant is 20.', 'INVALID_QUANTITY');
        }
        existing.quantity += quantity;
        existing.updatedAt = now;
      } else {
        this.items.push({
          id: crypto.randomUUID(),
          groupId,
          dishId,
          addedByUserId: userId,
          quantity,
          createdAt: now,
          updatedAt: now,
        });
      }
      this.invalidateConfirmations(groupId, now);
      return this.hydrate(groupId, userId);
    });
  }

  async updateGroupItem(
    userId: string,
    rawGroupId: string,
    rawItemId: string,
    rawQty: number
  ): Promise<GroupOrderSessionDTO> {
    return this.runLocked(async () => {
      const groupId = this.assertUuid(rawGroupId, 'groupId');
      const itemId = this.assertUuid(rawItemId, 'itemId');
      const quantity = this.validateQty(rawQty, true);
      const session = this.sessions.get(groupId);
      if (!session) throw new CommerceNotFoundError('Group order session not found.', 'GROUP_NOT_FOUND');
      const now = this.nowFn();
      if (this.isExpired(session, now)) {
        session.status = 'EXPIRED';
        throw new CommerceConflictError('This group order session has expired.', 'GROUP_EXPIRED');
      }
      if (session.status !== 'OPEN' && session.status !== 'PREVIEWED') {
        throw new CommerceConflictError(`Cannot modify items while group status is ${session.status}.`, 'GROUP_NOT_OPEN');
      }
      const idx = this.items.findIndex((i) => i.id === itemId && i.groupId === groupId);
      if (idx === -1) throw new CommerceNotFoundError('Group cart item not found.', 'ITEM_NOT_FOUND');
      if (this.items[idx].addedByUserId !== userId) {
        throw new CommerceForbiddenError(
          'Participants can only update their own items in the shared cart.',
          'ITEM_OWNERSHIP_REQUIRED'
        );
      }
      if (quantity === 0) {
        this.items.splice(idx, 1);
      } else {
        this.items[idx].quantity = quantity;
        this.items[idx].updatedAt = now;
      }
      this.invalidateConfirmations(groupId, now);
      return this.hydrate(groupId, userId);
    });
  }

  async removeGroupItem(userId: string, groupId: string, itemId: string): Promise<GroupOrderSessionDTO> {
    return this.updateGroupItem(userId, groupId, itemId, 0);
  }

  async previewGroupOrder(userId: string, rawGroupId: string): Promise<GroupOrderPreviewResponse> {
    return this.runLocked(async () => {
      const groupId = this.assertUuid(rawGroupId, 'groupId');
      const group = await this.hydrate(groupId, userId);
      if (group.ownerUserId !== userId) {
        throw new CommerceForbiddenError('Only the group owner can preview and confirm the final group order.', 'OWNER_ONLY_ACTION');
      }
      if (group.status === 'EXPIRED') {
        throw new CommerceConflictError('This group order session has expired.', 'GROUP_EXPIRED');
      }
      if (group.status !== 'OPEN' && group.status !== 'PREVIEWED') {
        throw new CommerceConflictError(`Group order cannot be previewed in status ${group.status}.`, 'GROUP_NOT_OPEN');
      }
      if (group.items.length === 0) throw new CommerceValidationError('Group cart is empty.', 'EMPTY_CART');
      if (!group.restaurant.isOpen) throw new CommercePolicyRejectedError('Group restaurant is currently closed.', 'RESTAURANT_CLOSED');
      if (group.safetySummary.hasUnsafeItems) {
        throw new CommercePolicyRejectedError(
          `Group cart contains unsafe item(s): ${group.safetySummary.unsafeItemMessages.join(' | ')}`,
          'GROUP_UNSAFE_ITEMS',
          { unsafeItems: group.safetySummary.unsafeItemMessages }
        );
      }

      const now = this.nowFn();
      const ownerMember = group.members.find((m) => m.userId === userId)!;
      const estimatedEta = group.safetySummary.estimatedEtaMinutes ?? 30;
      const ownerProfile = await this.authStore.getProfile(userId);
      const restInput = this.restaurantMap.get(group.restaurant.id)!;
      const receiptItems: SafetyReceiptItem[] = group.items.map((i) => ({
        dishId: i.dishId,
        name: `${i.dishName} (${i.addedByName})`,
        vegType: i.vegType,
        jainFriendly: i.jainFriendly,
        allergens: [...i.allergens],
        unitPrice: i.unitPrice,
        quantity: i.quantity,
        lineTotal: i.lineTotal,
        prepMinutes: i.prepMinutes,
      }));
      const maxPrepMinutes = Math.max(...group.items.map((i) => i.prepMinutes));
      const eta = {
        estimatedMinutes: estimatedEta,
        maxPrepMinutes,
        travelMinutes: Math.max(0, estimatedEta - maxPrepMinutes),
        distanceKm: 0,
        isEstimate: true as const,
        disclaimer: 'ETA is estimated from dish prep time and delivery distance.',
      };
      const snapshotHash = computeCartSnapshotHash({
        userId,
        restaurantId: restInput.id,
        restaurantName: restInput.name,
        restaurantCity: restInput.city,
        restaurantLat: restInput.lat,
        restaurantLng: restInput.lng,
        restaurantOpenHours: restInput.open_hours,
        items: group.items.map((i) => ({
          dishId: `${i.dishId}:${i.addedByUserId}`,
          name: i.dishName,
          vegType: i.vegType,
          jainFriendly: i.jainFriendly,
          allergens: [...i.allergens],
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          lineTotal: i.lineTotal,
          prepMinutes: i.prepMinutes,
        })),
        subtotalAmount: group.subtotal,
        totalAmount: group.subtotal,
        estimatedEtaMinutes: estimatedEta,
        maxPrepMinutes,
        etaDistanceKm: eta.distanceKm,
        deliveryAddress: ownerProfile.deliveryAddress,
        city: restInput.city,
        userLat: ownerProfile.lat ?? restInput.lat,
        userLng: ownerProfile.lng ?? restInput.lng,
        diet: group.safetySummary.strictestDiet,
        profileDefaultBudget: ownerMember.defaultBudget,
        profileAllergens: group.safetySummary.unionRawAllergens,
        canonicalAllergens: group.safetySummary.unionAllergens,
        conversationalExcludeAllergens: group.safetySummary.unionAllergens,
        conversationalMaxTotal: null,
        conversationalMaxEta: null,
        requiresAcknowledgement: group.safetySummary.requiresAcknowledgement,
      });
      const confirmationId = generateConfirmationId();
      const expiresAt = new Date(now.getTime() + GROUP_CONFIRMATION_TTL_MS);

      const receipt = buildSafetyReceipt({
        generatedAt: now.toISOString(),
        userDiet: group.safetySummary.strictestDiet as SupportedDiet,
        allergenState: {
          rawDeclared: group.safetySummary.unionRawAllergens,
          canonicalExcluded: group.safetySummary.unionAllergens as never,
          aliasMappings: {},
          unknownAllergens: group.safetySummary.unknownAllergens,
          hasUnknownAllergens: group.safetySummary.hasUnknownAllergens,
          fishAllergyDeclared: group.safetySummary.fishAllergyDeclared,
          allergenDetectionIncomplete:
            group.safetySummary.fishAllergyDeclared || group.safetySummary.hasUnknownAllergens,
          requiresClarification: group.safetySummary.requiresClarification,
          safeBlock: group.safetySummary.hasUnknownAllergens,
          limitations: group.safetySummary.limitations,
        },
        conversationalExcludeAllergens: group.safetySummary.unionAllergens,
        missingAllergenWarnings: [],
        restaurant: {
          id: group.restaurant.id,
          name: group.restaurant.name,
          isOpen: group.restaurant.isOpen,
          openHours: group.restaurant.openHours,
        },
        items: receiptItems,
        budget: {
          passed: true,
          totalAmount: group.subtotal,
          profileBudget: ownerMember.defaultBudget,
          conversationalMaxTotal: null,
          exceedsProfileBudget: group.safetySummary.exceedsOwnerBudget,
          requiresProfileBudgetAcknowledgement: group.safetySummary.exceedsOwnerBudget,
          exceedsHighValueThreshold: group.safetySummary.exceedsHighValueThreshold,
          requiresHighValueAcknowledgement: group.safetySummary.exceedsHighValueThreshold,
          exceedsConversationalMaxTotal: false,
          requiresAdditionalAcknowledgement: group.safetySummary.requiresAcknowledgement,
          requiresExplicitConfirmation: true,
          failureCode: null,
          failureReason: null,
        },
        acknowledgementReasons: group.safetySummary.acknowledgementReasons,
        eta,
        confirmationId,
        expiresAt: expiresAt.toISOString(),
      });

      this.invalidateConfirmations(groupId, now);
      this.confirmations.set(confirmationId, {
        id: confirmationId,
        groupId,
        ownerUserId: userId,
        cartSnapshotHash: snapshotHash,
        itemsSnapshot: receiptItems,
        subtotalAmount: group.subtotal,
        totalAmount: group.subtotal,
        estimatedEtaMinutes: estimatedEta,
        requiresAcknowledgement: group.safetySummary.requiresAcknowledgement,
        safetyReceipt: receipt,
        expiresAt,
        consumedAt: null,
        invalidatedAt: null,
        createdAt: now,
      });
      this.sessions.get(groupId)!.status = 'PREVIEWED';
      this.sessions.get(groupId)!.updatedAt = now;

      const updatedGroup = await this.hydrate(groupId, userId);
      return {
        groupId,
        confirmation_id: confirmationId,
        expires_at: expiresAt.toISOString(),
        requires_acknowledgement: group.safetySummary.requiresAcknowledgement,
        acknowledgement_reasons: group.safetySummary.acknowledgementReasons,
        safety_receipt: receipt,
        safety_summary: updatedGroup.safetySummary,
        group: updatedGroup,
      };
    });
  }

  async placeGroupOrder(
    userId: string,
    rawGroupId: string,
    payload: PlaceGroupOrderPayload
  ): Promise<{ group: GroupOrderSessionDTO; orderId: string; status: string }> {
    return this.runLocked(async () => {
      const groupId = this.assertUuid(rawGroupId, 'groupId');
      const confirmationId = (payload.confirmation_id ?? payload.confirmationId ?? '').trim();
      if (!confirmationId) {
        throw new CommerceValidationError('confirmation_id is required.', 'MISSING_CONFIRMATION_ID');
      }
      const acknowledged = payload.acknowledge === true;
      const session = this.sessions.get(groupId);
      if (!session) throw new CommerceNotFoundError('Group order session not found.', 'GROUP_NOT_FOUND');
      if (session.ownerUserId !== userId) {
        throw new CommerceForbiddenError('Only the group owner can place the group order.', 'OWNER_ONLY_ACTION');
      }
      if (session.status === 'ORDERED') {
        throw new CommerceConflictError('Group order has already been placed.', 'GROUP_ALREADY_ORDERED');
      }
      const now = this.nowFn();
      if (this.isExpired(session, now)) {
        session.status = 'EXPIRED';
        throw new CommerceConflictError('This group order session has expired.', 'GROUP_EXPIRED');
      }
      if (session.status === 'CLOSED') {
        throw new CommerceConflictError('Group order session is closed.', 'GROUP_NOT_OPEN');
      }

      const conf = this.confirmations.get(confirmationId);
      if (!conf || conf.groupId !== groupId || conf.ownerUserId !== userId) {
        throw new CommerceNotFoundError('Invalid confirmation_id for this group.', 'CONFIRMATION_NOT_FOUND');
      }
      if (conf.consumedAt) {
        throw new CommerceConflictError('Confirmation has already been used.', 'CONFIRMATION_ALREADY_USED');
      }
      if (conf.invalidatedAt) {
        throw new CommerceConflictError('Confirmation was invalidated by a group change. Please preview again.', 'CONFIRMATION_INVALIDATED');
      }
      if (conf.expiresAt.getTime() <= now.getTime()) {
        throw new CommerceConflictError('Confirmation has expired. Please preview again.', 'CONFIRMATION_EXPIRED');
      }
      if (conf.requiresAcknowledgement && !acknowledged) {
        throw new CommercePolicyRejectedError('Explicit acknowledgement is required before placing this group order.', 'ACKNOWLEDGEMENT_REQUIRED');
      }

      const currentGroup = await this.hydrate(groupId, userId);
      if (!currentGroup.restaurant.isOpen) {
        throw new CommercePolicyRejectedError('Group restaurant is currently closed.', 'RESTAURANT_CLOSED');
      }
      if (currentGroup.safetySummary.hasUnsafeItems) {
        throw new CommercePolicyRejectedError(
          `Group cart failed final safety check: ${currentGroup.safetySummary.unsafeItemMessages.join(' | ')}`,
          'GROUP_UNSAFE_ITEMS'
        );
      }

      const ownerProfile = await this.authStore.getProfile(userId);
      const restInput = this.restaurantMap.get(currentGroup.restaurant.id)!;
      const maxPrepMinutes = Math.max(...currentGroup.items.map((i) => i.prepMinutes));
      const estimatedEta = currentGroup.safetySummary.estimatedEtaMinutes ?? 30;
      const currentHash = computeCartSnapshotHash({
        userId,
        restaurantId: restInput.id,
        restaurantName: restInput.name,
        restaurantCity: restInput.city,
        restaurantLat: restInput.lat,
        restaurantLng: restInput.lng,
        restaurantOpenHours: restInput.open_hours,
        items: currentGroup.items.map((i) => ({
          dishId: `${i.dishId}:${i.addedByUserId}`,
          name: i.dishName,
          vegType: i.vegType,
          jainFriendly: i.jainFriendly,
          allergens: [...i.allergens],
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          lineTotal: i.lineTotal,
          prepMinutes: i.prepMinutes,
        })),
        subtotalAmount: currentGroup.subtotal,
        totalAmount: currentGroup.subtotal,
        estimatedEtaMinutes: estimatedEta,
        maxPrepMinutes,
        etaDistanceKm: 0,
        deliveryAddress: ownerProfile.deliveryAddress,
        city: restInput.city,
        userLat: ownerProfile.lat ?? restInput.lat,
        userLng: ownerProfile.lng ?? restInput.lng,
        diet: currentGroup.safetySummary.strictestDiet,
        profileDefaultBudget: ownerProfile.defaultBudget,
        profileAllergens: currentGroup.safetySummary.unionRawAllergens,
        canonicalAllergens: currentGroup.safetySummary.unionAllergens,
        conversationalExcludeAllergens: currentGroup.safetySummary.unionAllergens,
        conversationalMaxTotal: null,
        conversationalMaxEta: null,
        requiresAcknowledgement: currentGroup.safetySummary.requiresAcknowledgement,
      });
      if (currentHash !== conf.cartSnapshotHash) {
        throw new CommerceConflictError('Group cart or member restrictions changed after preview. Please preview again.', 'CONFIRMATION_STALE');
      }

      const orderId = crypto.randomUUID();
      if (this.commerceStore) {
        const orderRecord: OrderDTO = {
          orderId,
          userId,
          restaurantId: currentGroup.restaurant.id,
          restaurantName: currentGroup.restaurant.name,
          confirmationId,
          status: 'PLACED',
          subtotal: conf.subtotalAmount,
          total: conf.totalAmount,
          estimatedEtaMinutes: conf.estimatedEtaMinutes,
          deliveryAddress: ownerProfile.deliveryAddress,
          city: currentGroup.restaurant.city,
          acknowledged,
          requiresAcknowledgement: conf.requiresAcknowledgement,
          safetyReceipt: conf.safetyReceipt,
          items: currentGroup.items.map((i) => ({
            dishId: i.dishId,
            name: `${i.dishName} (${i.addedByName})`,
            vegType: i.vegType,
            jainFriendly: i.jainFriendly,
            allergens: [...i.allergens],
            unitPrice: i.unitPrice,
            quantity: i.quantity,
            lineTotal: i.lineTotal,
            prepMinutes: i.prepMinutes,
          })),
          statusHistory: [
            {
              id: crypto.randomUUID(),
              status: 'PLACED',
              note: `Group order "${currentGroup.title}" placed by ${ownerProfile.name} (${currentGroup.memberCount} participants).`,
              actor: 'user',
              changedAt: now.toISOString(),
            },
          ],
          placedAt: now.toISOString(),
          cancelledAt: null,
          updatedAt: now.toISOString(),
        };
        const internalOrders = (this.commerceStore as unknown as { orders?: Map<string, OrderDTO> }).orders;
        if (internalOrders instanceof Map) {
          internalOrders.set(orderId, orderRecord);
        }
      }

      conf.consumedAt = now;
      session.status = 'ORDERED';
      session.orderId = orderId;
      session.closedAt = now;
      session.updatedAt = now;

      const updatedGroup = await this.hydrate(groupId, userId);
      return {
        group: updatedGroup,
        orderId,
        status: 'PLACED',
      };
    });
  }

  async closeGroup(userId: string, rawGroupId: string): Promise<GroupOrderSessionDTO> {
    return this.runLocked(async () => {
      const groupId = this.assertUuid(rawGroupId, 'groupId');
      const session = this.sessions.get(groupId);
      if (!session) throw new CommerceNotFoundError('Group order session not found.', 'GROUP_NOT_FOUND');
      if (session.ownerUserId !== userId) {
        throw new CommerceForbiddenError('Only the group owner can close this session.', 'OWNER_ONLY_ACTION');
      }
      if (session.status === 'ORDERED') {
        throw new CommerceConflictError('Cannot close a group order that has already been placed.', 'GROUP_ALREADY_ORDERED');
      }
      const now = this.nowFn();
      this.invalidateConfirmations(groupId, now);
      session.status = 'CLOSED';
      session.closedAt = now;
      session.updatedAt = now;
      return this.hydrate(groupId, userId);
    });
  }

  async getGroupOrderTracking(userId: string, rawGroupId: string): Promise<GroupOrderTrackingDTO> {
    const groupId = this.assertUuid(rawGroupId, 'groupId');
    const session = this.sessions.get(groupId);
    if (!session) {
      throw new CommerceNotFoundError('Group order session not found.', 'GROUP_NOT_FOUND');
    }
    const memberRecs = this.members.filter((m) => m.groupId === groupId);
    const caller = memberRecs.find((m) => m.userId === userId);
    if (!caller) {
      throw new CommerceForbiddenError(
        'Only active members of this group can track its order.',
        'NOT_GROUP_MEMBER'
      );
    }
    if (!session.orderId) {
      throw new CommerceNotFoundError(
        'No order has been placed for this group yet.',
        'GROUP_ORDER_NOT_FOUND'
      );
    }
    const internalOrders = (this.commerceStore as unknown as { orders?: Map<string, OrderDTO> })
      ?.orders;
    const order = internalOrders instanceof Map ? internalOrders.get(session.orderId) : undefined;
    if (!order) {
      throw new CommerceNotFoundError('Linked group order not found.', 'ORDER_NOT_FOUND');
    }

    return {
      groupId: session.id,
      groupTitle: session.title,
      groupStatus: session.status,
      currentUserRole: caller.role,
      isOwner: session.ownerUserId === userId,
      participantCount: memberRecs.length,
      orderId: order.orderId,
      restaurantId: order.restaurantId,
      restaurantName: order.restaurantName,
      city: order.city,
      status: order.status,
      subtotal: order.subtotal,
      total: order.total,
      estimatedEtaMinutes: order.estimatedEtaMinutes,
      etaDisclaimer:
        order.safetyReceipt.eta.disclaimer ??
        'ETA is estimated from dish prep time and delivery distance.',
      dietChecked: order.safetyReceipt.dietChecked.userDiet,
      allergensExcluded: [...order.safetyReceipt.allergensExcluded.canonicalExcluded],
      items: order.items.map((i) => ({
        dishId: i.dishId,
        name: i.name,
        vegType: (i.vegType === 'veg' || i.vegType === 'egg' ? i.vegType : 'nonveg') as
          | 'veg'
          | 'egg'
          | 'nonveg',
        jainFriendly: i.jainFriendly,
        allergens: [...i.allergens],
        unitPrice: i.unitPrice,
        quantity: i.quantity,
        lineTotal: i.lineTotal,
        prepMinutes: i.prepMinutes,
      })),
      statusHistory: order.statusHistory.map((h) => ({
        id: h.id,
        status: h.status,
        note: h.note,
        actor: h.actor,
        changedAt: h.changedAt,
      })),
      placedAt: order.placedAt,
      cancelledAt: order.cancelledAt,
      updatedAt: order.updatedAt,
    };
  }
}
