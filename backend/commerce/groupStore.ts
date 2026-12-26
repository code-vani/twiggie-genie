import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { TwiggyDatabase } from '../../database/connection.ts';
import {
  dishes,
  groupOrderConfirmations,
  groupOrderItems,
  groupOrderMembers,
  groupOrderSessions,
  orderItems,
  orderPreviewConfirmations,
  orders,
  orderStatusHistory,
  restaurants,
  userProfiles,
} from '../../database/schema.ts';
import type { SupportedDiet } from '../../shared/types/auth.ts';
import type { SafetyReceiptItem } from '../../shared/types/commerce.ts';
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
import { normalizeDietPreference } from '../policy/index.ts';
import {
  CommerceConflictError,
  CommerceForbiddenError,
  CommerceNotFoundError,
  CommercePolicyRejectedError,
  CommerceValidationError,
} from './errors.ts';
import {
  buildGroupMemberDTO,
  evaluateGroupDishEligibility,
  evaluateGroupOrderPolicy,
  type GroupMemberPolicyProfile,
} from './groupPolicy.ts';
import { computeCartSnapshotHash, generateConfirmationId } from './orderSimulator.ts';
import { buildSafetyReceipt } from './safetyReceipt.ts';

export const DEFAULT_GROUP_EXPIRY_MINUTES = 120;
export const GROUP_CONFIRMATION_TTL_MS = 5 * 60 * 1000;
const JOIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function generateGroupJoinCode(length = 8): string {
  const bytes = crypto.randomBytes(length);
  let code = '';
  for (let i = 0; i < length; i++) {
    code += JOIN_CODE_ALPHABET[bytes[i] % JOIN_CODE_ALPHABET.length];
  }
  return code;
}

export function normalizeJoinCode(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new CommerceValidationError('joinCode is required.', 'INVALID_JOIN_CODE');
  }
  let cleaned = raw.trim();
  // Accept full share links containing ?join=CODE
  const match = /[?&]join=([A-Za-z0-9_-]+)/i.exec(cleaned);
  if (match) {
    cleaned = match[1];
  }
  cleaned = cleaned.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (cleaned.length < 6 || cleaned.length > 16) {
    throw new CommerceValidationError('Invalid group join code format.', 'INVALID_JOIN_CODE');
  }
  return cleaned;
}

export interface GroupOrderStore {
  createGroup(userId: string, payload: CreateGroupOrderPayload): Promise<GroupOrderSessionDTO>;
  listUserGroups(userId: string): Promise<GroupOrderSummaryDTO[]>;
  joinGroup(userId: string, joinCode: string): Promise<GroupOrderSessionDTO>;
  getGroup(userId: string, groupId: string): Promise<GroupOrderSessionDTO>;
  addGroupItem(
    userId: string,
    groupId: string,
    payload: AddGroupCartItemPayload
  ): Promise<GroupOrderSessionDTO>;
  updateGroupItem(
    userId: string,
    groupId: string,
    itemId: string,
    quantity: number
  ): Promise<GroupOrderSessionDTO>;
  removeGroupItem(userId: string, groupId: string, itemId: string): Promise<GroupOrderSessionDTO>;
  previewGroupOrder(userId: string, groupId: string): Promise<GroupOrderPreviewResponse>;
  placeGroupOrder(
    userId: string,
    groupId: string,
    payload: PlaceGroupOrderPayload
  ): Promise<{ group: GroupOrderSessionDTO; orderId: string; status: string }>;
  getGroupOrderTracking(userId: string, groupId: string): Promise<GroupOrderTrackingDTO>;
  closeGroup(userId: string, groupId: string): Promise<GroupOrderSessionDTO>;
}

function assertValidUuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new CommerceValidationError(`Invalid ${label} format.`, 'INVALID_UUID');
  }
  return value.trim();
}

function toPolicyRestaurant(row: typeof restaurants.$inferSelect): PolicyRestaurantInput {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    description: row.description,
    lat: row.lat,
    lng: row.lng,
    rating: row.rating,
    open_hours: row.openHours,
    is_open: row.isOpen,
    price_band: row.priceBand,
  };
}

function toPolicyDish(row: typeof dishes.$inferSelect): PolicyDishInput {
  return {
    id: row.id,
    restaurant_id: row.restaurantId,
    name: row.name,
    veg_type: row.vegType as 'veg' | 'egg' | 'nonveg',
    jain_friendly: row.jainFriendly,
    spice_level: row.spiceLevel,
    allergens: [...row.allergens],
    price: row.price,
    prep_minutes: row.prepMinutes,
    rating: row.rating,
  };
}

function isGroupExpired(status: string, expiresAt: Date, now: Date): boolean {
  return (status === 'OPEN' || status === 'PREVIEWED') && expiresAt.getTime() <= now.getTime();
}

function validateQuantity(raw: number, allowZero = false): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    throw new CommerceValidationError('quantity must be an integer.', 'INVALID_QUANTITY');
  }
  const min = allowZero ? 0 : 1;
  if (raw < min || raw > 20) {
    throw new CommerceValidationError(
      `quantity must be between ${min} and 20.`,
      'INVALID_QUANTITY'
    );
  }
  return raw;
}

export function createDrizzleGroupOrderStore(getDb: () => TwiggyDatabase): GroupOrderStore {
  async function loadHydratedGroup(
    db: TwiggyDatabase,
    groupId: string,
    requestingUserId: string
  ): Promise<GroupOrderSessionDTO> {
    const [sessionRow] = await db
      .select()
      .from(groupOrderSessions)
      .where(eq(groupOrderSessions.id, groupId))
      .limit(1);

    if (!sessionRow) {
      throw new CommerceNotFoundError('Group order session not found.', 'GROUP_NOT_FOUND');
    }

    const memberRows = await db
      .select({
        member: groupOrderMembers,
        profile: userProfiles,
      })
      .from(groupOrderMembers)
      .innerJoin(userProfiles, eq(groupOrderMembers.userId, userProfiles.userId))
      .where(eq(groupOrderMembers.groupId, groupId))
      .orderBy(asc(groupOrderMembers.joinedAt));

    const callerMember = memberRows.find((r) => r.member.userId === requestingUserId);
    if (!callerMember) {
      throw new CommerceForbiddenError(
        'Only group members can view this group order.',
        'NOT_GROUP_MEMBER'
      );
    }

    const now = new Date();
    let effectiveStatus = sessionRow.status as GroupOrderStatus;
    if (isGroupExpired(effectiveStatus, sessionRow.expiresAt, now)) {
      effectiveStatus = 'EXPIRED';
      await db
        .update(groupOrderSessions)
        .set({ status: 'EXPIRED', updatedAt: now })
        .where(eq(groupOrderSessions.id, groupId));
    }

    const [restaurantRow] = await db
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, sessionRow.restaurantId))
      .limit(1);
    if (!restaurantRow) {
      throw new CommerceNotFoundError('Group restaurant not found.', 'RESTAURANT_NOT_FOUND');
    }

    const itemRows = await db
      .select({
        item: groupOrderItems,
        dish: dishes,
        adder: userProfiles,
      })
      .from(groupOrderItems)
      .innerJoin(dishes, eq(groupOrderItems.dishId, dishes.id))
      .innerJoin(userProfiles, eq(groupOrderItems.addedByUserId, userProfiles.userId))
      .where(eq(groupOrderItems.groupId, groupId))
      .orderBy(asc(groupOrderItems.createdAt));

    const memberProfiles: GroupMemberPolicyProfile[] = memberRows.map((r) => ({
      userId: r.profile.userId,
      name: r.profile.name,
      role: r.member.role as 'owner' | 'participant',
      diet: normalizeDietPreference(r.profile.diet),
      allergens: [...r.profile.allergens],
      city: r.profile.city,
      lat: r.profile.lat,
      lng: r.profile.lng,
      defaultBudget: r.profile.defaultBudget,
    }));

    const evaluation = evaluateGroupOrderPolicy({
      members: memberProfiles,
      restaurant: toPolicyRestaurant(restaurantRow),
      items: itemRows.map((row) => ({
        itemId: row.item.id,
        dish: toPolicyDish(row.dish),
        quantity: row.item.quantity,
        addedByUserId: row.item.addedByUserId,
        addedByName: row.adder.name,
      })),
    });

    const ownerRow = memberRows.find((r) => r.member.userId === sessionRow.ownerUserId);

    const items: GroupCartItemDTO[] = itemRows.map((row) => {
      const ev = evaluation.itemEvaluations.get(row.item.id);
      return {
        id: row.item.id,
        dishId: row.dish.id,
        dishName: row.dish.name,
        restaurantId: row.dish.restaurantId,
        vegType: row.dish.vegType as 'veg' | 'egg' | 'nonveg',
        jainFriendly: row.dish.jainFriendly,
        spiceLevel: row.dish.spiceLevel,
        allergens: [...row.dish.allergens],
        unitPrice: row.dish.price,
        quantity: row.item.quantity,
        lineTotal: row.dish.price * row.item.quantity,
        prepMinutes: row.dish.prepMinutes,
        addedByUserId: row.item.addedByUserId,
        addedByName: row.adder.name,
        updatedAt: row.item.updatedAt.toISOString(),
        eligible: ev?.eligible ?? true,
        violations: ev?.violations ?? [],
      };
    });

    return {
      id: sessionRow.id,
      joinCode: sessionRow.joinCode,
      title: sessionRow.title,
      status: effectiveStatus,
      ownerUserId: sessionRow.ownerUserId,
      ownerName: ownerRow?.profile.name ?? 'Group Owner',
      restaurant: {
        id: restaurantRow.id,
        name: restaurantRow.name,
        city: restaurantRow.city,
        cuisine: restaurantRow.cuisine,
        rating: restaurantRow.rating,
        openHours: restaurantRow.openHours,
        isOpen: restaurantRow.isOpen,
        hasSuspiciousContent: restaurantRow.hasSuspiciousContent,
      },
      currentUserRole: callerMember.member.role as 'owner' | 'participant',
      orderId: sessionRow.orderId,
      memberCount: memberRows.length,
      itemCount: items.reduce((acc, i) => acc + i.quantity, 0),
      subtotal: evaluation.summary.totalAmount,
      members: memberRows.map((r, idx) =>
        buildGroupMemberDTO(memberProfiles[idx], r.member.joinedAt.toISOString())
      ),
      items,
      safetySummary: evaluation.summary,
      expiresAt: sessionRow.expiresAt.toISOString(),
      closedAt: sessionRow.closedAt ? sessionRow.closedAt.toISOString() : null,
      createdAt: sessionRow.createdAt.toISOString(),
      updatedAt: sessionRow.updatedAt.toISOString(),
    };
  }

  async function invalidateActiveConfirmations(
    tx: TwiggyDatabase,
    groupId: string,
    now: Date
  ): Promise<void> {
    await tx
      .update(groupOrderConfirmations)
      .set({ invalidatedAt: now })
      .where(
        and(
          eq(groupOrderConfirmations.groupId, groupId),
          isNull(groupOrderConfirmations.consumedAt),
          isNull(groupOrderConfirmations.invalidatedAt)
        )
      );
    await tx
      .update(groupOrderSessions)
      .set({ status: 'OPEN', updatedAt: now })
      .where(and(eq(groupOrderSessions.id, groupId), eq(groupOrderSessions.status, 'PREVIEWED')));
  }

  return {
    async createGroup(userId, payload) {
      const restaurantId = (payload.restaurantId ?? payload.restaurant_id ?? '').trim().toUpperCase();
      if (!restaurantId) {
        throw new CommerceValidationError('restaurantId is required.', 'MISSING_RESTAURANT_ID');
      }
      const title = (payload.title ?? 'Group Order').trim().slice(0, 120) || 'Group Order';
      const expiryMinutes =
        typeof payload.expiresInMinutes === 'number' &&
        Number.isFinite(payload.expiresInMinutes) &&
        payload.expiresInMinutes >= 15 &&
        payload.expiresInMinutes <= 1440
          ? Math.round(payload.expiresInMinutes)
          : DEFAULT_GROUP_EXPIRY_MINUTES;

      const db = getDb();
      const [restRow] = await db
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, restaurantId))
        .limit(1);
      if (!restRow) {
        throw new CommerceNotFoundError(`Restaurant "${restaurantId}" not found.`, 'RESTAURANT_NOT_FOUND');
      }
      if (!restRow.isOpen) {
        throw new CommercePolicyRejectedError(
          `Restaurant "${restRow.name}" (${restRow.id}) is currently closed.`,
          'RESTAURANT_CLOSED'
        );
      }

      const [ownerProfile] = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.userId, userId))
        .limit(1);
      if (!ownerProfile) {
        throw new CommerceNotFoundError('User profile not found.', 'PROFILE_NOT_FOUND');
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + expiryMinutes * 60 * 1000);

      let createdId = '';
      for (let attempt = 0; attempt < 5; attempt++) {
        const joinCode = generateGroupJoinCode(8);
        try {
          createdId = await db.transaction(async (tx) => {
            const [inserted] = await tx
              .insert(groupOrderSessions)
              .values({
                joinCode,
                ownerUserId: userId,
                restaurantId,
                title,
                status: 'OPEN',
                expiresAt,
                createdAt: now,
                updatedAt: now,
              })
              .returning({ id: groupOrderSessions.id });

            await tx.insert(groupOrderMembers).values({
              groupId: inserted.id,
              userId,
              role: 'owner',
              joinedAt: now,
            });
            return inserted.id;
          });
          break;
        } catch (err) {
          if (attempt === 4) throw err;
        }
      }

      return loadHydratedGroup(db, createdId, userId);
    },

    async listUserGroups(userId) {
      const db = getDb();
      const memberships = await db
        .select({
          group: groupOrderSessions,
          role: groupOrderMembers.role,
          restaurant: restaurants,
        })
        .from(groupOrderMembers)
        .innerJoin(groupOrderSessions, eq(groupOrderMembers.groupId, groupOrderSessions.id))
        .innerJoin(restaurants, eq(groupOrderSessions.restaurantId, restaurants.id))
        .where(eq(groupOrderMembers.userId, userId))
        .orderBy(desc(groupOrderSessions.updatedAt));

      if (memberships.length === 0) return [];
      const groupIds = memberships.map((m) => m.group.id);
      const ownerIds = Array.from(new Set(memberships.map((m) => m.group.ownerUserId)));

      const [allMembers, allItems, ownerProfiles] = await Promise.all([
        db
          .select({ groupId: groupOrderMembers.groupId })
          .from(groupOrderMembers)
          .where(inArray(groupOrderMembers.groupId, groupIds)),
        db
          .select({
            groupId: groupOrderItems.groupId,
            quantity: groupOrderItems.quantity,
            price: dishes.price,
          })
          .from(groupOrderItems)
          .innerJoin(dishes, eq(groupOrderItems.dishId, dishes.id))
          .where(inArray(groupOrderItems.groupId, groupIds)),
        db
          .select({ userId: userProfiles.userId, name: userProfiles.name })
          .from(userProfiles)
          .where(inArray(userProfiles.userId, ownerIds)),
      ]);

      const ownerNameMap = new Map(ownerProfiles.map((p) => [p.userId, p.name]));
      const memberCountMap = new Map<string, number>();
      for (const m of allMembers) {
        memberCountMap.set(m.groupId, (memberCountMap.get(m.groupId) ?? 0) + 1);
      }
      const itemCountMap = new Map<string, number>();
      const subtotalMap = new Map<string, number>();
      for (const i of allItems) {
        itemCountMap.set(i.groupId, (itemCountMap.get(i.groupId) ?? 0) + i.quantity);
        subtotalMap.set(i.groupId, (subtotalMap.get(i.groupId) ?? 0) + i.quantity * i.price);
      }

      const now = new Date();
      return memberships.map((m) => {
        const status = isGroupExpired(m.group.status, m.group.expiresAt, now)
          ? 'EXPIRED'
          : (m.group.status as GroupOrderStatus);
        return {
          id: m.group.id,
          joinCode: m.group.joinCode,
          title: m.group.title,
          status,
          ownerUserId: m.group.ownerUserId,
          ownerName: ownerNameMap.get(m.group.ownerUserId) ?? 'Group Owner',
          currentUserRole: m.role as 'owner' | 'participant',
          restaurantId: m.restaurant.id,
          restaurantName: m.restaurant.name,
          restaurantCity: m.restaurant.city,
          restaurantIsOpen: m.restaurant.isOpen,
          memberCount: memberCountMap.get(m.group.id) ?? 1,
          itemCount: itemCountMap.get(m.group.id) ?? 0,
          subtotal: subtotalMap.get(m.group.id) ?? 0,
          orderId: m.group.orderId,
          expiresAt: m.group.expiresAt.toISOString(),
          createdAt: m.group.createdAt.toISOString(),
          updatedAt: m.group.updatedAt.toISOString(),
        };
      });
    },

    async joinGroup(userId, rawJoinCode) {
      const joinCode = normalizeJoinCode(rawJoinCode);
      const db = getDb();
      const now = new Date();

      const groupId = await db.transaction(async (tx) => {
        const [sessionRow] = await tx
          .select()
          .from(groupOrderSessions)
          .where(eq(groupOrderSessions.joinCode, joinCode))
          .for('update')
          .limit(1);

        if (!sessionRow) {
          throw new CommerceNotFoundError('Invalid or unknown group join code.', 'GROUP_NOT_FOUND');
        }
        if (isGroupExpired(sessionRow.status, sessionRow.expiresAt, now)) {
          await tx
            .update(groupOrderSessions)
            .set({ status: 'EXPIRED', updatedAt: now })
            .where(eq(groupOrderSessions.id, sessionRow.id));
          throw new CommerceConflictError('This group order session has expired.', 'GROUP_EXPIRED');
        }
        if (sessionRow.status === 'CLOSED' || sessionRow.status === 'ORDERED') {
          throw new CommerceConflictError(
            `This group order is already ${sessionRow.status.toLowerCase()} and cannot accept new members.`,
            'GROUP_NOT_OPEN'
          );
        }

        const [existing] = await tx
          .select()
          .from(groupOrderMembers)
          .where(
            and(
              eq(groupOrderMembers.groupId, sessionRow.id),
              eq(groupOrderMembers.userId, userId)
            )
          )
          .limit(1);

        if (existing) {
          throw new CommerceConflictError(
            'You are already a member of this group order.',
            'ALREADY_GROUP_MEMBER'
          );
        }

        await tx.insert(groupOrderMembers).values({
          groupId: sessionRow.id,
          userId,
          role: 'participant',
          joinedAt: now,
        });

        await invalidateActiveConfirmations(tx as unknown as TwiggyDatabase, sessionRow.id, now);
        return sessionRow.id;
      });

      return loadHydratedGroup(db, groupId, userId);
    },

    async getGroup(userId, rawGroupId) {
      const groupId = assertValidUuid(rawGroupId, 'groupId');
      return loadHydratedGroup(getDb(), groupId, userId);
    },

    async addGroupItem(userId, rawGroupId, payload) {
      const groupId = assertValidUuid(rawGroupId, 'groupId');
      const dishId = (payload.dishId ?? payload.dish_id ?? '').trim().toUpperCase();
      if (!dishId) {
        throw new CommerceValidationError('dishId is required.', 'MISSING_DISH_ID');
      }
      const quantity = validateQuantity(payload.quantity, false);
      const db = getDb();
      const now = new Date();

      await db.transaction(async (tx) => {
        const [sessionRow] = await tx
          .select()
          .from(groupOrderSessions)
          .where(eq(groupOrderSessions.id, groupId))
          .for('update')
          .limit(1);
        if (!sessionRow) {
          throw new CommerceNotFoundError('Group order session not found.', 'GROUP_NOT_FOUND');
        }
        if (isGroupExpired(sessionRow.status, sessionRow.expiresAt, now)) {
          await tx
            .update(groupOrderSessions)
            .set({ status: 'EXPIRED', updatedAt: now })
            .where(eq(groupOrderSessions.id, groupId));
          throw new CommerceConflictError('This group order session has expired.', 'GROUP_EXPIRED');
        }
        if (sessionRow.status !== 'OPEN' && sessionRow.status !== 'PREVIEWED') {
          throw new CommerceConflictError(
            `Cannot modify items while group status is ${sessionRow.status}.`,
            'GROUP_NOT_OPEN'
          );
        }

        const memberRows = await tx
          .select({ member: groupOrderMembers, profile: userProfiles })
          .from(groupOrderMembers)
          .innerJoin(userProfiles, eq(groupOrderMembers.userId, userProfiles.userId))
          .where(eq(groupOrderMembers.groupId, groupId));

        if (!memberRows.some((m) => m.member.userId === userId)) {
          throw new CommerceForbiddenError('Only group members can add items.', 'NOT_GROUP_MEMBER');
        }

        const [restaurantRow] = await tx
          .select()
          .from(restaurants)
          .where(eq(restaurants.id, sessionRow.restaurantId))
          .limit(1);
        if (!restaurantRow || !restaurantRow.isOpen) {
          throw new CommercePolicyRejectedError('Group restaurant is currently closed.', 'RESTAURANT_CLOSED');
        }

        const [dishRow] = await tx.select().from(dishes).where(eq(dishes.id, dishId)).limit(1);
        if (!dishRow) {
          throw new CommerceNotFoundError(`Dish "${dishId}" not found.`, 'DISH_NOT_FOUND');
        }
        if (dishRow.restaurantId !== sessionRow.restaurantId) {
          throw new CommerceConflictError(
            `Dish "${dishId}" belongs to restaurant ${dishRow.restaurantId}, not group restaurant ${sessionRow.restaurantId}.`,
            'GROUP_RESTAURANT_MISMATCH'
          );
        }

        const memberProfiles: GroupMemberPolicyProfile[] = memberRows.map((r) => ({
          userId: r.profile.userId,
          name: r.profile.name,
          role: r.member.role as 'owner' | 'participant',
          diet: normalizeDietPreference(r.profile.diet),
          allergens: [...r.profile.allergens],
          city: r.profile.city,
          defaultBudget: r.profile.defaultBudget,
        }));

        const safetyCheck = evaluateGroupDishEligibility(
          memberProfiles,
          toPolicyRestaurant(restaurantRow),
          toPolicyDish(dishRow)
        );
        if (!safetyCheck.eligible) {
          throw new CommercePolicyRejectedError(
            safetyCheck.violations.map((v) => v.message).join(' '),
            safetyCheck.violations[0]?.code ?? 'GROUP_POLICY_VIOLATION',
            { violations: safetyCheck.violations }
          );
        }

        const [existingItem] = await tx
          .select()
          .from(groupOrderItems)
          .where(
            and(
              eq(groupOrderItems.groupId, groupId),
              eq(groupOrderItems.dishId, dishId),
              eq(groupOrderItems.addedByUserId, userId)
            )
          )
          .limit(1);

        if (existingItem) {
          const nextQty = existingItem.quantity + quantity;
          if (nextQty > 20) {
            throw new CommerceValidationError('Maximum quantity per dish per participant is 20.', 'INVALID_QUANTITY');
          }
          await tx
            .update(groupOrderItems)
            .set({ quantity: nextQty, updatedAt: now })
            .where(eq(groupOrderItems.id, existingItem.id));
        } else {
          await tx.insert(groupOrderItems).values({
            groupId,
            dishId,
            addedByUserId: userId,
            quantity,
            createdAt: now,
            updatedAt: now,
          });
        }

        await invalidateActiveConfirmations(tx as unknown as TwiggyDatabase, groupId, now);
      });

      return loadHydratedGroup(db, groupId, userId);
    },

    async updateGroupItem(userId, rawGroupId, rawItemId, rawQty) {
      const groupId = assertValidUuid(rawGroupId, 'groupId');
      const itemId = assertValidUuid(rawItemId, 'itemId');
      const quantity = validateQuantity(rawQty, true);
      const db = getDb();
      const now = new Date();

      await db.transaction(async (tx) => {
        const [sessionRow] = await tx
          .select()
          .from(groupOrderSessions)
          .where(eq(groupOrderSessions.id, groupId))
          .for('update')
          .limit(1);
        if (!sessionRow) {
          throw new CommerceNotFoundError('Group order session not found.', 'GROUP_NOT_FOUND');
        }
        if (isGroupExpired(sessionRow.status, sessionRow.expiresAt, now)) {
          await tx
            .update(groupOrderSessions)
            .set({ status: 'EXPIRED', updatedAt: now })
            .where(eq(groupOrderSessions.id, groupId));
          throw new CommerceConflictError('This group order session has expired.', 'GROUP_EXPIRED');
        }
        if (sessionRow.status !== 'OPEN' && sessionRow.status !== 'PREVIEWED') {
          throw new CommerceConflictError(
            `Cannot modify items while group status is ${sessionRow.status}.`,
            'GROUP_NOT_OPEN'
          );
        }

        const [itemRow] = await tx
          .select()
          .from(groupOrderItems)
          .where(and(eq(groupOrderItems.id, itemId), eq(groupOrderItems.groupId, groupId)))
          .limit(1);
        if (!itemRow) {
          throw new CommerceNotFoundError('Group cart item not found.', 'ITEM_NOT_FOUND');
        }
        if (itemRow.addedByUserId !== userId) {
          throw new CommerceForbiddenError(
            'Participants can only update their own items in the shared cart.',
            'ITEM_OWNERSHIP_REQUIRED'
          );
        }

        if (quantity === 0) {
          await tx.delete(groupOrderItems).where(eq(groupOrderItems.id, itemId));
        } else {
          await tx
            .update(groupOrderItems)
            .set({ quantity, updatedAt: now })
            .where(eq(groupOrderItems.id, itemId));
        }

        await invalidateActiveConfirmations(tx as unknown as TwiggyDatabase, groupId, now);
      });

      return loadHydratedGroup(db, groupId, userId);
    },

    async removeGroupItem(userId, rawGroupId, rawItemId) {
      return this.updateGroupItem(userId, rawGroupId, rawItemId, 0);
    },

    async previewGroupOrder(userId, rawGroupId) {
      const groupId = assertValidUuid(rawGroupId, 'groupId');
      const db = getDb();
      const now = new Date();

      const group = await loadHydratedGroup(db, groupId, userId);
      if (group.ownerUserId !== userId) {
        throw new CommerceForbiddenError(
          'Only the group owner can preview and confirm the final group order.',
          'OWNER_ONLY_ACTION'
        );
      }
      if (group.status === 'EXPIRED') {
        throw new CommerceConflictError('This group order session has expired.', 'GROUP_EXPIRED');
      }
      if (group.status !== 'OPEN' && group.status !== 'PREVIEWED') {
        throw new CommerceConflictError(
          `Group order cannot be previewed in status ${group.status}.`,
          'GROUP_NOT_OPEN'
        );
      }
      if (group.items.length === 0) {
        throw new CommerceValidationError('Group cart is empty.', 'EMPTY_CART');
      }
      if (!group.restaurant.isOpen) {
        throw new CommercePolicyRejectedError('Group restaurant is currently closed.', 'RESTAURANT_CLOSED');
      }
      if (group.safetySummary.hasUnsafeItems) {
        throw new CommercePolicyRejectedError(
          `Group cart contains unsafe item(s): ${group.safetySummary.unsafeItemMessages.join(' | ')}`,
          'GROUP_UNSAFE_ITEMS',
          { unsafeItems: group.safetySummary.unsafeItemMessages }
        );
      }

      const [restRow] = await db
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, group.restaurant.id))
        .limit(1);
      const ownerMember = group.members.find((m) => m.userId === userId)!;
      const estimatedEta = group.safetySummary.estimatedEtaMinutes ?? 30;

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

      const ownerProfileRow = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.userId, userId))
        .limit(1);
      const ownerRow = ownerProfileRow[0];

      const snapshotHash = computeCartSnapshotHash({
        userId,
        restaurantId: restRow.id,
        restaurantName: restRow.name,
        restaurantCity: restRow.city,
        restaurantLat: restRow.lat,
        restaurantLng: restRow.lng,
        restaurantOpenHours: restRow.openHours,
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
        deliveryAddress: ownerRow?.deliveryAddress ?? '',
        city: restRow.city,
        userLat: ownerRow?.lat ?? restRow.lat,
        userLng: ownerRow?.lng ?? restRow.lng,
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
          id: restRow.id,
          name: restRow.name,
          isOpen: restRow.isOpen,
          openHours: restRow.openHours,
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

      await db.transaction(async (tx) => {
        await invalidateActiveConfirmations(tx as unknown as TwiggyDatabase, groupId, now);
        await tx.insert(groupOrderConfirmations).values({
          id: confirmationId,
          groupId,
          ownerUserId: userId,
          cartSnapshotHash: snapshotHash,
          itemsSnapshot: receiptItems as unknown[],
          subtotalAmount: group.subtotal,
          totalAmount: group.subtotal,
          estimatedEtaMinutes: estimatedEta,
          requiresAcknowledgement: group.safetySummary.requiresAcknowledgement,
          safetyReceipt: receipt as unknown as Record<string, unknown>,
          expiresAt,
          createdAt: now,
        });
        await tx
          .update(groupOrderSessions)
          .set({ status: 'PREVIEWED', updatedAt: now })
          .where(eq(groupOrderSessions.id, groupId));
      });

      const updatedGroup = await loadHydratedGroup(db, groupId, userId);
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
    },

    async placeGroupOrder(userId, rawGroupId, payload) {
      const groupId = assertValidUuid(rawGroupId, 'groupId');
      const confirmationId = (payload.confirmation_id ?? payload.confirmationId ?? '').trim();
      if (!confirmationId) {
        throw new CommerceValidationError('confirmation_id is required.', 'MISSING_CONFIRMATION_ID');
      }
      const acknowledged = payload.acknowledge === true;
      const db = getDb();
      const now = new Date();

      const placedOrderId = await db.transaction(async (tx) => {
        const [sessionRow] = await tx
          .select()
          .from(groupOrderSessions)
          .where(eq(groupOrderSessions.id, groupId))
          .for('update')
          .limit(1);
        if (!sessionRow) {
          throw new CommerceNotFoundError('Group order session not found.', 'GROUP_NOT_FOUND');
        }
        if (sessionRow.ownerUserId !== userId) {
          throw new CommerceForbiddenError(
            'Only the group owner can place the group order.',
            'OWNER_ONLY_ACTION'
          );
        }
        if (sessionRow.status === 'ORDERED') {
          throw new CommerceConflictError('Group order has already been placed.', 'GROUP_ALREADY_ORDERED');
        }
        if (isGroupExpired(sessionRow.status, sessionRow.expiresAt, now)) {
          await tx
            .update(groupOrderSessions)
            .set({ status: 'EXPIRED', updatedAt: now })
            .where(eq(groupOrderSessions.id, groupId));
          throw new CommerceConflictError('This group order session has expired.', 'GROUP_EXPIRED');
        }
        if (sessionRow.status === 'CLOSED') {
          throw new CommerceConflictError('Group order session is closed.', 'GROUP_NOT_OPEN');
        }

        const [confRow] = await tx
          .select()
          .from(groupOrderConfirmations)
          .where(
            and(
              eq(groupOrderConfirmations.id, confirmationId),
              eq(groupOrderConfirmations.groupId, groupId),
              eq(groupOrderConfirmations.ownerUserId, userId)
            )
          )
          .for('update')
          .limit(1);
        if (!confRow) {
          throw new CommerceNotFoundError('Invalid confirmation_id for this group.', 'CONFIRMATION_NOT_FOUND');
        }
        if (confRow.consumedAt) {
          throw new CommerceConflictError('Confirmation has already been used.', 'CONFIRMATION_ALREADY_USED');
        }
        if (confRow.invalidatedAt) {
          throw new CommerceConflictError(
            'Confirmation was invalidated by a group change. Please preview again.',
            'CONFIRMATION_INVALIDATED'
          );
        }
        if (confRow.expiresAt.getTime() <= now.getTime()) {
          throw new CommerceConflictError('Confirmation has expired. Please preview again.', 'CONFIRMATION_EXPIRED');
        }
        if (confRow.requiresAcknowledgement && !acknowledged) {
          throw new CommercePolicyRejectedError(
            'Explicit acknowledgement is required before placing this group order.',
            'ACKNOWLEDGEMENT_REQUIRED'
          );
        }

        // Re-check live group safety inside the transaction
        const memberRows = await tx
          .select({ member: groupOrderMembers, profile: userProfiles })
          .from(groupOrderMembers)
          .innerJoin(userProfiles, eq(groupOrderMembers.userId, userProfiles.userId))
          .where(eq(groupOrderMembers.groupId, groupId));
        const [restRow] = await tx
          .select()
          .from(restaurants)
          .where(eq(restaurants.id, sessionRow.restaurantId))
          .limit(1);
        const itemRows = await tx
          .select({ item: groupOrderItems, dish: dishes, adder: userProfiles })
          .from(groupOrderItems)
          .innerJoin(dishes, eq(groupOrderItems.dishId, dishes.id))
          .innerJoin(userProfiles, eq(groupOrderItems.addedByUserId, userProfiles.userId))
          .where(eq(groupOrderItems.groupId, groupId));

        if (!restRow || !restRow.isOpen) {
          throw new CommercePolicyRejectedError('Group restaurant is currently closed.', 'RESTAURANT_CLOSED');
        }
        if (itemRows.length === 0) {
          throw new CommerceValidationError('Group cart is empty.', 'EMPTY_CART');
        }

        const memberProfiles: GroupMemberPolicyProfile[] = memberRows.map((r) => ({
          userId: r.profile.userId,
          name: r.profile.name,
          role: r.member.role as 'owner' | 'participant',
          diet: normalizeDietPreference(r.profile.diet),
          allergens: [...r.profile.allergens],
          city: r.profile.city,
          defaultBudget: r.profile.defaultBudget,
        }));
        const evaluation = evaluateGroupOrderPolicy({
          members: memberProfiles,
          restaurant: toPolicyRestaurant(restRow),
          items: itemRows.map((row) => ({
            itemId: row.item.id,
            dish: toPolicyDish(row.dish),
            quantity: row.item.quantity,
            addedByUserId: row.item.addedByUserId,
            addedByName: row.adder.name,
          })),
        });
        if (evaluation.summary.hasUnsafeItems) {
          throw new CommercePolicyRejectedError(
            `Group cart failed final safety check: ${evaluation.summary.unsafeItemMessages.join(' | ')}`,
            'GROUP_UNSAFE_ITEMS'
          );
        }

        const ownerProfile = memberRows.find((r) => r.member.userId === userId)!.profile;
        const maxPrepMinutes = Math.max(...itemRows.map((r) => r.dish.prepMinutes));
        const estimatedEta = evaluation.summary.estimatedEtaMinutes ?? 30;
        const currentHash = computeCartSnapshotHash({
          userId,
          restaurantId: restRow.id,
          restaurantName: restRow.name,
          restaurantCity: restRow.city,
          restaurantLat: restRow.lat,
          restaurantLng: restRow.lng,
          restaurantOpenHours: restRow.openHours,
          items: itemRows.map((i) => ({
            dishId: `${i.dish.id}:${i.item.addedByUserId}`,
            name: i.dish.name,
            vegType: i.dish.vegType,
            jainFriendly: i.dish.jainFriendly,
            allergens: [...i.dish.allergens],
            quantity: i.item.quantity,
            unitPrice: i.dish.price,
            lineTotal: i.dish.price * i.item.quantity,
            prepMinutes: i.dish.prepMinutes,
          })),
          subtotalAmount: evaluation.summary.totalAmount,
          totalAmount: evaluation.summary.totalAmount,
          estimatedEtaMinutes: estimatedEta,
          maxPrepMinutes,
          etaDistanceKm: 0,
          deliveryAddress: ownerProfile.deliveryAddress,
          city: restRow.city,
          userLat: ownerProfile.lat ?? restRow.lat,
          userLng: ownerProfile.lng ?? restRow.lng,
          diet: evaluation.summary.strictestDiet,
          profileDefaultBudget: ownerProfile.defaultBudget,
          profileAllergens: evaluation.summary.unionRawAllergens,
          canonicalAllergens: evaluation.summary.unionAllergens,
          conversationalExcludeAllergens: evaluation.summary.unionAllergens,
          conversationalMaxTotal: null,
          conversationalMaxEta: null,
          requiresAcknowledgement: evaluation.summary.requiresAcknowledgement,
        });
        if (currentHash !== confRow.cartSnapshotHash) {
          throw new CommerceConflictError(
            'Group cart or member restrictions changed after preview. Please preview again.',
            'CONFIRMATION_STALE'
          );
        }

        // Bridge into existing orders table cleanly via a matching confirmation record
        await tx.insert(orderPreviewConfirmations).values({
          id: confirmationId,
          userId,
          cartId: groupId,
          restaurantId: restRow.id,
          cartSnapshotHash: confRow.cartSnapshotHash,
          itemsSnapshot: confRow.itemsSnapshot,
          subtotalAmount: confRow.subtotalAmount,
          totalAmount: confRow.totalAmount,
          estimatedEtaMinutes: confRow.estimatedEtaMinutes,
          requiresAcknowledgement: confRow.requiresAcknowledgement,
          requiresProfileBudgetAck: evaluation.summary.exceedsOwnerBudget,
          requiresHighValueAck: evaluation.summary.exceedsHighValueThreshold,
          conversationalMaxTotal: null,
          conversationalMaxEta: null,
          conversationalExcludeAllergens: evaluation.summary.unionAllergens,
          deliveryAddress: ownerProfile.deliveryAddress,
          safetyReceipt: confRow.safetyReceipt,
          expiresAt: confRow.expiresAt,
          consumedAt: now,
          createdAt: now,
        });

        const [orderRow] = await tx
          .insert(orders)
          .values({
            userId,
            restaurantId: restRow.id,
            restaurantName: restRow.name,
            confirmationId,
            status: 'PLACED',
            subtotalAmount: confRow.subtotalAmount,
            totalAmount: confRow.totalAmount,
            estimatedEtaMinutes: confRow.estimatedEtaMinutes,
            deliveryAddress: ownerProfile.deliveryAddress,
            city: restRow.city,
            acknowledged,
            requiresAcknowledgement: confRow.requiresAcknowledgement,
            safetyReceipt: confRow.safetyReceipt,
            placedAt: now,
            updatedAt: now,
          })
          .returning({ id: orders.id });

        await tx.insert(orderItems).values(
          itemRows.map((r) => ({
            orderId: orderRow.id,
            dishId: r.dish.id,
            dishName: `${r.dish.name} (${r.adder.name})`,
            vegType: r.dish.vegType,
            jainFriendly: r.dish.jainFriendly,
            allergensSnapshot: [...r.dish.allergens],
            unitPrice: r.dish.price,
            quantity: r.item.quantity,
            lineTotal: r.dish.price * r.item.quantity,
            prepMinutes: r.dish.prepMinutes,
            createdAt: now,
          }))
        );

        await tx.insert(orderStatusHistory).values({
          orderId: orderRow.id,
          status: 'PLACED',
          note: `Group order "${sessionRow.title}" placed by ${ownerProfile.name} (${memberRows.length} participants).`,
          actor: 'user',
          changedAt: now,
        });

        await tx
          .update(groupOrderConfirmations)
          .set({ consumedAt: now })
          .where(eq(groupOrderConfirmations.id, confirmationId));

        await tx
          .update(groupOrderSessions)
          .set({ status: 'ORDERED', orderId: orderRow.id, closedAt: now, updatedAt: now })
          .where(eq(groupOrderSessions.id, groupId));

        return orderRow.id;
      });

      const updatedGroup = await loadHydratedGroup(db, groupId, userId);
      return {
        group: updatedGroup,
        orderId: placedOrderId,
        status: 'PLACED',
      };
    },

    async closeGroup(userId, rawGroupId) {
      const groupId = assertValidUuid(rawGroupId, 'groupId');
      const db = getDb();
      const now = new Date();

      await db.transaction(async (tx) => {
        const [sessionRow] = await tx
          .select()
          .from(groupOrderSessions)
          .where(eq(groupOrderSessions.id, groupId))
          .for('update')
          .limit(1);
        if (!sessionRow) {
          throw new CommerceNotFoundError('Group order session not found.', 'GROUP_NOT_FOUND');
        }
        if (sessionRow.ownerUserId !== userId) {
          throw new CommerceForbiddenError('Only the group owner can close this session.', 'OWNER_ONLY_ACTION');
        }
        if (sessionRow.status === 'ORDERED') {
          throw new CommerceConflictError('Cannot close a group order that has already been placed.', 'GROUP_ALREADY_ORDERED');
        }

        await invalidateActiveConfirmations(tx as unknown as TwiggyDatabase, groupId, now);
        await tx
          .update(groupOrderSessions)
          .set({ status: 'CLOSED', closedAt: now, updatedAt: now })
          .where(eq(groupOrderSessions.id, groupId));
      });

      return loadHydratedGroup(db, groupId, userId);
    },

    async getGroupOrderTracking(userId, rawGroupId) {
      const groupId = assertValidUuid(rawGroupId, 'groupId');
      const db = getDb();

      const [sessionRow] = await db
        .select()
        .from(groupOrderSessions)
        .where(eq(groupOrderSessions.id, groupId))
        .limit(1);
      if (!sessionRow) {
        throw new CommerceNotFoundError('Group order session not found.', 'GROUP_NOT_FOUND');
      }

      const memberRows = await db
        .select({
          userId: groupOrderMembers.userId,
          role: groupOrderMembers.role,
        })
        .from(groupOrderMembers)
        .where(eq(groupOrderMembers.groupId, groupId));

      const caller = memberRows.find((m) => m.userId === userId);
      if (!caller) {
        throw new CommerceForbiddenError(
          'Only active members of this group can track its order.',
          'NOT_GROUP_MEMBER'
        );
      }

      if (!sessionRow.orderId) {
        throw new CommerceNotFoundError(
          'No order has been placed for this group yet.',
          'GROUP_ORDER_NOT_FOUND'
        );
      }

      const [orderRow] = await db
        .select({
          id: orders.id,
          restaurantId: orders.restaurantId,
          restaurantName: orders.restaurantName,
          city: orders.city,
          status: orders.status,
          subtotalAmount: orders.subtotalAmount,
          totalAmount: orders.totalAmount,
          estimatedEtaMinutes: orders.estimatedEtaMinutes,
          safetyReceipt: orders.safetyReceipt,
          placedAt: orders.placedAt,
          cancelledAt: orders.cancelledAt,
          updatedAt: orders.updatedAt,
        })
        .from(orders)
        .where(eq(orders.id, sessionRow.orderId))
        .limit(1);

      if (!orderRow) {
        throw new CommerceNotFoundError('Linked group order not found.', 'ORDER_NOT_FOUND');
      }

      const [itemRows, historyRows] = await Promise.all([
        db
          .select({
            dishId: orderItems.dishId,
            dishName: orderItems.dishName,
            vegType: orderItems.vegType,
            jainFriendly: orderItems.jainFriendly,
            allergensSnapshot: orderItems.allergensSnapshot,
            unitPrice: orderItems.unitPrice,
            quantity: orderItems.quantity,
            lineTotal: orderItems.lineTotal,
            prepMinutes: orderItems.prepMinutes,
          })
          .from(orderItems)
          .where(eq(orderItems.orderId, orderRow.id)),
        db
          .select({
            id: orderStatusHistory.id,
            status: orderStatusHistory.status,
            note: orderStatusHistory.note,
            actor: orderStatusHistory.actor,
            changedAt: orderStatusHistory.changedAt,
          })
          .from(orderStatusHistory)
          .where(eq(orderStatusHistory.orderId, orderRow.id))
          .orderBy(asc(orderStatusHistory.changedAt)),
      ]);

      const receipt = (orderRow.safetyReceipt ?? {}) as {
        dietChecked?: { userDiet?: string };
        allergensExcluded?: { canonicalExcluded?: string[] };
        eta?: { disclaimer?: string };
      };

      return {
        groupId: sessionRow.id,
        groupTitle: sessionRow.title,
        groupStatus: sessionRow.status as GroupOrderStatus,
        currentUserRole: caller.role as 'owner' | 'participant',
        isOwner: sessionRow.ownerUserId === userId,
        participantCount: memberRows.length,
        orderId: orderRow.id,
        restaurantId: orderRow.restaurantId,
        restaurantName: orderRow.restaurantName,
        city: orderRow.city,
        status: orderRow.status as GroupOrderTrackingDTO['status'],
        subtotal: orderRow.subtotalAmount,
        total: orderRow.totalAmount,
        estimatedEtaMinutes: orderRow.estimatedEtaMinutes,
        etaDisclaimer:
          receipt.eta?.disclaimer ??
          'ETA is estimated from dish prep time and delivery distance.',
        dietChecked: receipt.dietChecked?.userDiet ?? 'veg',
        allergensExcluded: Array.isArray(receipt.allergensExcluded?.canonicalExcluded)
          ? [...receipt.allergensExcluded.canonicalExcluded]
          : [],
        items: itemRows.map((i) => ({
          dishId: i.dishId,
          name: i.dishName,
          vegType: i.vegType as 'veg' | 'egg' | 'nonveg',
          jainFriendly: i.jainFriendly,
          allergens: [...i.allergensSnapshot],
          unitPrice: i.unitPrice,
          quantity: i.quantity,
          lineTotal: i.lineTotal,
          prepMinutes: i.prepMinutes,
        })),
        statusHistory: historyRows.map((h) => ({
          id: String(h.id),
          status: h.status,
          note: h.note,
          actor: h.actor,
          changedAt: h.changedAt.toISOString(),
        })),
        placedAt: orderRow.placedAt.toISOString(),
        cancelledAt: orderRow.cancelledAt ? orderRow.cancelledAt.toISOString() : null,
        updatedAt: orderRow.updatedAt.toISOString(),
      };
    },
  };
}
