import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { TwiggyDatabase } from '../../database/connection.ts';
import {
  cartItems,
  carts,
  dishes,
  orderItems,
  orderPreviewConfirmations,
  orders,
  orderStatusHistory,
  restaurants,
  userProfiles,
} from '../../database/schema.ts';
import type {
  CartDTO,
  CartItemDTO,
  CartMutationMode,
  DiscoveryQueryOptions,
  OrderDTO,
  OrderLifecycleStatus,
  OrderPreviewRequestPayload,
  OrderPreviewResponse,
  OrderStatusHistoryDTO,
  PlaceOrderRequestPayload,
  RestaurantDiscoveryResponse,
  RestaurantMenuResponse,
  SafetyReceipt,
  SafetyReceiptItem,
} from '../../shared/types/commerce.ts';
import type {
  ConversationalConstraints,
  PolicyDishInput,
  PolicyRestaurantInput,
  PolicyUserContext,
} from '../../shared/types/policy.ts';
import {
  combineAllergenDeclarations,
  estimateEtaMinutes,
  evaluateCartPolicy,
  evaluateDishAllergens,
  evaluateDishDiet,
  getDefaultCoordinatesForCity,
  mergeConversationalConstraints,
  normalizeConversationalConstraints,
  normalizeDietPreference,
  PolicyValidationError,
  validateCoordinates,
} from '../policy/index.ts';
import {
  discoverRestaurantsAndDishes,
  buildRestaurantMenu,
  resolveEffectiveStrictDiet,
} from './discovery.ts';
import {
  CommerceConflictError,
  CommerceError,
  CommerceForbiddenError,
  CommerceNotFoundError,
  CommercePolicyRejectedError,
  CommerceValidationError,
} from './errors.ts';
import {
  canCancelOrderStatus,
  computeCartSnapshotHash,
  generateConfirmationId,
  getNextOrderLifecycleStatus,
} from './orderSimulator.ts';
import { buildSafetyReceipt } from './safetyReceipt.ts';

export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface MutateCartItemInput {
  dishId: string;
  quantity: number;
  mode?: CartMutationMode;
  replaceCart?: boolean;
  constraints?: ConversationalConstraints | null;
  explicitUserReset?: boolean;
  strictDiet?: string | null;
}

export interface CommerceStore {
  discoverRestaurants(
    userId: string,
    options?: DiscoveryQueryOptions
  ): Promise<RestaurantDiscoveryResponse>;
  getRestaurantMenu(
    userId: string,
    restaurantId: string,
    conversationalExcludeAllergens?: string[],
    strictDiet?: string | null
  ): Promise<RestaurantMenuResponse>;
  getCart(userId: string): Promise<CartDTO>;
  mutateCartItem(userId: string, input: MutateCartItemInput): Promise<CartDTO>;
  removeCartItem(userId: string, dishId: string): Promise<CartDTO>;
  clearCart(userId: string): Promise<CartDTO>;
  resetCartConstraints(userId: string, retainedAllergens?: string[]): Promise<CartDTO>;
  previewOrder(
    userId: string,
    rawPayload?: OrderPreviewRequestPayload | null
  ): Promise<OrderPreviewResponse>;
  placeOrder(userId: string, rawPayload: PlaceOrderRequestPayload): Promise<OrderDTO>;
  listOrders(userId: string): Promise<OrderDTO[]>;
  getOrder(userId: string, orderId: string): Promise<OrderDTO>;
  cancelOrder(userId: string, orderId: string, note?: string): Promise<OrderDTO>;
  advanceOrderStatus(userId: string, orderId: string, note?: string): Promise<OrderDTO>;
}

function assertValidUuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new CommerceValidationError(`Invalid ${label} format.`, 'INVALID_UUID');
  }
  return value.trim();
}

function toPolicyRestaurant(
  row: typeof restaurants.$inferSelect
): PolicyRestaurantInput {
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
    hasSuspiciousContent: row.hasSuspiciousContent,
  };
}

function toPolicyDish(row: typeof dishes.$inferSelect): PolicyDishInput {
  return {
    id: row.id,
    restaurant_id: row.restaurantId,
    name: row.name,
    veg_type: row.vegType,
    jain_friendly: row.jainFriendly,
    spice_level: row.spiceLevel,
    allergens: row.allergens,
    price: row.price,
    prep_minutes: row.prepMinutes,
    rating: row.rating,
  };
}

function toPolicyUser(row: typeof userProfiles.$inferSelect): PolicyUserContext {
  return {
    userId: row.userId,
    city: row.city,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet,
    allergens: [...row.allergens],
    defaultBudget: row.defaultBudget ?? null,
  };
}

function parsePreviewExplicitReset(raw?: OrderPreviewRequestPayload | null): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return false;
  }
  const flag = raw.reset_constraints ?? raw.explicit_user_reset ?? raw.explicitUserReset;
  if (flag === undefined) {
    return false;
  }
  if (typeof flag !== 'boolean') {
    throw new CommerceValidationError('reset_constraints must be a boolean.');
  }
  return flag;
}

function parsePreviewConstraints(
  raw?: OrderPreviewRequestPayload | null
): ConversationalConstraints {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { maxTotal: null, maxEtaMinutes: null, excludeAllergens: [] };
  }
  const nested = raw.constraints ?? {};
  const maxTotal =
    raw.max_total !== undefined ? raw.max_total : nested.maxTotal ?? null;
  const maxEta =
    raw.max_eta !== undefined ? raw.max_eta : nested.maxEtaMinutes ?? null;
  const excludeAllergens =
    raw.exclude_allergens !== undefined
      ? raw.exclude_allergens
      : nested.excludeAllergens ?? [];

  try {
    return normalizeConversationalConstraints({
      maxTotal,
      maxEtaMinutes: maxEta,
      excludeAllergens,
    });
  } catch (error) {
    if (error instanceof PolicyValidationError) {
      throw new CommerceValidationError(error.message, error.code);
    }
    throw error;
  }
}

function resolveSafeCartUserCoords(
  userCity: string,
  lat: number | null | undefined,
  lng: number | null | undefined
): { lat: number; lng: number } {
  if (lat == null && lng == null) {
    return getDefaultCoordinatesForCity(userCity);
  }
  if (lat == null || lng == null) {
    throw new CommerceValidationError(
      'Both user lat and lng must be provided together.',
      'INVALID_COORDINATES'
    );
  }
  return validateCoordinates({ lat, lng }, 'User coordinates');
}

function buildCartDTO(
  userId: string,
  userCity: string,
  userCoords: { lat?: number | null; lng?: number | null },
  cartRow: typeof carts.$inferSelect | undefined,
  restaurantRow: typeof restaurants.$inferSelect | undefined,
  joinedItems: Array<{
    cartItem: typeof cartItems.$inferSelect;
    dish: typeof dishes.$inferSelect;
  }>
): CartDTO {
  if (!cartRow || !restaurantRow || joinedItems.length === 0) {
    return {
      cartId: null,
      userId,
      restaurant: null,
      items: [],
      itemCount: 0,
      subtotal: 0,
      estimatedEta: null,
      constraints: {
        maxTotal: null,
        maxEtaMinutes: null,
        excludeAllergens: [],
      },
      updatedAt: null,
    };
  }

  const items: CartItemDTO[] = joinedItems
    .map(({ cartItem, dish }) => ({
      dishId: dish.id,
      name: dish.name,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      allergens: [...dish.allergens],
      unitPrice: dish.price,
      quantity: cartItem.quantity,
      lineTotal: dish.price * cartItem.quantity,
      prepMinutes: dish.prepMinutes,
      rating: dish.rating,
    }))
    .sort((a, b) => a.dishId.localeCompare(b.dishId));

  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);
  let estimatedEta;
  try {
    const resolvedCoords = resolveSafeCartUserCoords(
      userCity,
      userCoords.lat,
      userCoords.lng
    );
    estimatedEta = estimateEtaMinutes({
      prepMinutesList: items.map((item) => item.prepMinutes),
      origin: { lat: restaurantRow.lat, lng: restaurantRow.lng },
      destination: resolvedCoords,
    });
  } catch (error) {
    if (error instanceof PolicyValidationError) {
      throw new CommerceValidationError(error.message, error.code);
    }
    throw error;
  }

  return {
    cartId: cartRow.id,
    userId,
    restaurant: {
      id: restaurantRow.id,
      name: restaurantRow.name,
      city: restaurantRow.city,
      cuisine: restaurantRow.cuisine,
      isOpen: restaurantRow.isOpen,
      openHours: restaurantRow.openHours,
      lat: restaurantRow.lat,
      lng: restaurantRow.lng,
    },
    items,
    itemCount,
    subtotal,
    estimatedEta,
    constraints: {
      maxTotal: cartRow.conversationalMaxTotal ?? null,
      maxEtaMinutes: cartRow.conversationalMaxEta ?? null,
      excludeAllergens: [...(cartRow.conversationalExcludeAllergens ?? [])],
    },
    updatedAt: cartRow.updatedAt.toISOString(),
  };
}

function toOrderDTO(
  orderRow: typeof orders.$inferSelect,
  itemRows: Array<typeof orderItems.$inferSelect>,
  historyRows: Array<typeof orderStatusHistory.$inferSelect>
): OrderDTO {
  return {
    orderId: orderRow.id,
    userId: orderRow.userId,
    restaurantId: orderRow.restaurantId,
    restaurantName: orderRow.restaurantName,
    confirmationId: orderRow.confirmationId,
    status: orderRow.status as OrderLifecycleStatus,
    subtotal: orderRow.subtotalAmount,
    total: orderRow.totalAmount,
    estimatedEtaMinutes: orderRow.estimatedEtaMinutes,
    deliveryAddress: orderRow.deliveryAddress,
    city: orderRow.city,
    acknowledged: orderRow.acknowledged,
    requiresAcknowledgement: orderRow.requiresAcknowledgement,
    safetyReceipt: orderRow.safetyReceipt as unknown as SafetyReceipt,
    items: itemRows.map((item) => ({
      dishId: item.dishId,
      name: item.dishName,
      vegType: item.vegType,
      jainFriendly: item.jainFriendly,
      allergens: [...item.allergensSnapshot],
      unitPrice: item.unitPrice,
      quantity: item.quantity,
      lineTotal: item.lineTotal,
      prepMinutes: item.prepMinutes,
    })),
    statusHistory: historyRows.map(
      (h): OrderStatusHistoryDTO => ({
        id: h.id,
        status: h.status as OrderLifecycleStatus,
        note: h.note,
        actor: h.actor,
        changedAt: h.changedAt.toISOString(),
      })
    ),
    placedAt: orderRow.placedAt.toISOString(),
    cancelledAt: orderRow.cancelledAt ? orderRow.cancelledAt.toISOString() : null,
    updatedAt: orderRow.updatedAt.toISOString(),
  };
}

export function createDrizzleCommerceStore(
  getDb: () => TwiggyDatabase
): CommerceStore {
  async function loadUserProfile(dbOrTx: TwiggyDatabase, userId: string) {
    const [profile] = await dbOrTx
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, userId))
      .limit(1);
    if (!profile) {
      throw new CommerceNotFoundError('Authenticated user profile not found.', 'PROFILE_NOT_FOUND');
    }
    return profile;
  }

  async function loadHydratedCart(dbOrTx: TwiggyDatabase, userId: string) {
    const profile = await loadUserProfile(dbOrTx, userId);
    const [cartRow] = await dbOrTx
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);

    if (!cartRow) {
      return {
        profile,
        cartRow: undefined,
        restaurantRow: undefined,
        joinedItems: [] as Array<{
          cartItem: typeof cartItems.$inferSelect;
          dish: typeof dishes.$inferSelect;
        }>,
      };
    }

    const [restaurantRow] = await dbOrTx
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, cartRow.restaurantId))
      .limit(1);

    const rows = await dbOrTx
      .select({
        cartItem: cartItems,
        dish: dishes,
      })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .where(eq(cartItems.cartId, cartRow.id));

    return {
      profile,
      cartRow,
      restaurantRow,
      joinedItems: rows,
    };
  }

  async function invalidateActiveConfirmations(
    dbOrTx: TwiggyDatabase,
    userId: string
  ): Promise<void> {
    await dbOrTx
      .update(orderPreviewConfirmations)
      .set({ invalidatedAt: new Date() })
      .where(
        and(
          eq(orderPreviewConfirmations.userId, userId),
          isNull(orderPreviewConfirmations.consumedAt),
          isNull(orderPreviewConfirmations.invalidatedAt)
        )
      );
  }

  return {
    async discoverRestaurants(
      userId: string,
      options: DiscoveryQueryOptions = {}
    ): Promise<RestaurantDiscoveryResponse> {
      const db = getDb();
      const profile = await loadUserProfile(db, userId);
      const [restaurantRows, dishRows] = await Promise.all([
        db.select().from(restaurants),
        db.select().from(dishes),
      ]);

      try {
        return discoverRestaurantsAndDishes(
          toPolicyUser(profile),
          restaurantRows.map(toPolicyRestaurant),
          dishRows.map(toPolicyDish),
          options
        );
      } catch (error) {
        if (error instanceof PolicyValidationError) {
          throw new CommerceValidationError(error.message, error.code);
        }
        throw error;
      }
    },

    async getRestaurantMenu(
      userId: string,
      restaurantId: string,
      conversationalExcludeAllergens?: string[],
      strictDiet?: string | null
    ): Promise<RestaurantMenuResponse> {
      const db = getDb();
      const profile = await loadUserProfile(db, userId);
      const effectiveDiet = resolveEffectiveStrictDiet(profile.diet, strictDiet ?? undefined);

      const [restaurantRow] = await db
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, restaurantId.trim()))
        .limit(1);

      if (!restaurantRow) {
        throw new CommerceNotFoundError(
          `Restaurant "${restaurantId}" not found.`,
          'RESTAURANT_NOT_FOUND'
        );
      }

      const dishRows = await db
        .select()
        .from(dishes)
        .where(eq(dishes.restaurantId, restaurantRow.id));

      try {
        return buildRestaurantMenu(
          { ...toPolicyUser(profile), diet: effectiveDiet },
          toPolicyRestaurant(restaurantRow),
          dishRows.map(toPolicyDish),
          conversationalExcludeAllergens
        );
      } catch (error) {
        if (error instanceof PolicyValidationError) {
          throw new CommerceValidationError(error.message, error.code);
        }
        throw error;
      }
    },

    async getCart(userId: string): Promise<CartDTO> {
      const db = getDb();
      const { profile, cartRow, restaurantRow, joinedItems } = await loadHydratedCart(
        db,
        userId
      );
      return buildCartDTO(
        userId,
        profile.city,
        { lat: profile.lat, lng: profile.lng },
        cartRow,
        restaurantRow,
        joinedItems
      );
    },

    async mutateCartItem(
      userId: string,
      input: MutateCartItemInput
    ): Promise<CartDTO> {
      const dishId = typeof input.dishId === 'string' ? input.dishId.trim() : '';
      if (!dishId) {
        throw new CommerceValidationError('dish_id is required.', 'MISSING_DISH_ID');
      }

      const mode: CartMutationMode = input.mode ?? 'add';
      if (mode !== 'add' && mode !== 'set') {
        throw new CommerceValidationError(
          'mode must be either "add" or "set".',
          'INVALID_CART_MODE'
        );
      }

      if (
        typeof input.quantity !== 'number' ||
        !Number.isFinite(input.quantity) ||
        !Number.isInteger(input.quantity)
      ) {
        throw new CommerceValidationError(
          'quantity must be a whole integer.',
          'INVALID_QUANTITY'
        );
      }

      if (mode === 'add' && (input.quantity < 1 || input.quantity > 20)) {
        throw new CommerceValidationError(
          'For mode="add", quantity must be between 1 and 20.',
          'QUANTITY_OUT_OF_RANGE'
        );
      }
      if (mode === 'set' && (input.quantity < 0 || input.quantity > 20)) {
        throw new CommerceValidationError(
          'For mode="set", quantity must be between 0 and 20.',
          'QUANTITY_OUT_OF_RANGE'
        );
      }

      if (
        input.explicitUserReset !== undefined &&
        typeof input.explicitUserReset !== 'boolean'
      ) {
        throw new CommerceValidationError('explicitUserReset must be a boolean.');
      }

      const replaceCart = input.replaceCart === true;
      const explicitUserReset = input.explicitUserReset === true;
      let incomingConstraints;
      try {
        incomingConstraints = normalizeConversationalConstraints(input.constraints);
      } catch (error) {
        if (error instanceof PolicyValidationError) {
          throw new CommerceValidationError(error.message, error.code);
        }
        throw error;
      }

      const db = getDb();
      return db.transaction(async (tx) => {
        const txDb = tx as unknown as TwiggyDatabase;
        const profile = await loadUserProfile(txDb, userId);

        const [dishRow] = await tx
          .select()
          .from(dishes)
          .where(eq(dishes.id, dishId))
          .limit(1);

        if (!dishRow) {
          throw new CommerceNotFoundError(`Dish "${dishId}" not found.`, 'DISH_NOT_FOUND');
        }

        const [restaurantRow] = await tx
          .select()
          .from(restaurants)
          .where(eq(restaurants.id, dishRow.restaurantId))
          .limit(1);

        if (!restaurantRow) {
          throw new CommerceNotFoundError(
            `Restaurant "${dishRow.restaurantId}" not found.`,
            'RESTAURANT_NOT_FOUND'
          );
        }

        if (!restaurantRow.isOpen) {
          throw new CommerceConflictError(
            `Restaurant "${restaurantRow.name}" (${restaurantRow.id}) is currently closed and cannot accept orders.`,
            'RESTAURANT_CLOSED'
          );
        }

        if (restaurantRow.city.trim().toLowerCase() !== profile.city.trim().toLowerCase()) {
          throw new CommercePolicyRejectedError(
            `Restaurant "${restaurantRow.name}" is in ${restaurantRow.city}, which does not match your delivery city ${profile.city}.`,
            'CITY_MISMATCH'
          );
        }

        const [existingCart] = await tx
          .select()
          .from(carts)
          .where(eq(carts.userId, userId))
          .limit(1);

        const storedConstraints: ConversationalConstraints = existingCart
          ? {
              maxTotal: existingCart.conversationalMaxTotal ?? null,
              maxEtaMinutes: existingCart.conversationalMaxEta ?? null,
              excludeAllergens: [...(existingCart.conversationalExcludeAllergens ?? [])],
            }
          : { maxTotal: null, maxEtaMinutes: null, excludeAllergens: [] };

        const effectiveConstraints = mergeConversationalConstraints(
          storedConstraints,
          incomingConstraints,
          { source: 'user', explicitUserReset }
        );

        const effectiveDiet = resolveEffectiveStrictDiet(profile.diet, input.strictDiet ?? undefined);
        const userDiet = effectiveDiet;
        const allergenState = combineAllergenDeclarations(
          profile.allergens,
          effectiveConstraints.excludeAllergens
        );

        // Handle mode="set" with quantity=0 (remove item)
        if (mode === 'set' && input.quantity === 0) {
          if (!existingCart) {
            await invalidateActiveConfirmations(txDb, userId);
            return buildCartDTO(
              userId,
              profile.city,
              { lat: profile.lat, lng: profile.lng },
              undefined,
              undefined,
              []
            );
          }

          await tx
            .delete(cartItems)
            .where(and(eq(cartItems.cartId, existingCart.id), eq(cartItems.dishId, dishId)));

          const remainingJoined = await tx
            .select({ cartItem: cartItems, dish: dishes })
            .from(cartItems)
            .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
            .where(eq(cartItems.cartId, existingCart.id));

          if (remainingJoined.length === 0) {
            await tx.delete(carts).where(eq(carts.id, existingCart.id));
          } else {
            for (const existing of remainingJoined) {
              const dCheck = evaluateDishDiet(
                userDiet,
                existing.dish.vegType,
                existing.dish.jainFriendly
              );
              if (!dCheck.passed) {
                throw new CommercePolicyRejectedError(
                  `Remaining cart dish "${existing.dish.name}" no longer matches your diet: ${dCheck.failureReason}`,
                  dCheck.failureCode ?? 'DIET_INCOMPATIBLE'
                );
              }
              const aCheck = evaluateDishAllergens(allergenState, toPolicyDish(existing.dish));
              if (!aCheck.passed) {
                throw new CommercePolicyRejectedError(
                  `Remaining cart dish "${existing.dish.name}" violates allergen rules: ${aCheck.failureReason}`,
                  aCheck.failureCode ?? 'ALLERGEN_MATCH'
                );
              }
            }

            await tx
              .update(carts)
              .set({
                conversationalMaxTotal: effectiveConstraints.maxTotal,
                conversationalMaxEta: effectiveConstraints.maxEtaMinutes,
                conversationalExcludeAllergens: effectiveConstraints.excludeAllergens,
                updatedAt: new Date(),
              })
              .where(eq(carts.id, existingCart.id));
          }

          await invalidateActiveConfirmations(txDb, userId);
          const hydrated = await loadHydratedCart(txDb, userId);
          return buildCartDTO(
            userId,
            profile.city,
            { lat: profile.lat, lng: profile.lng },
            hydrated.cartRow,
            hydrated.restaurantRow,
            hydrated.joinedItems
          );
        }

        // Validate diet and allergens on target dish
        const dietAssessment = evaluateDishDiet(userDiet, dishRow.vegType, dishRow.jainFriendly);
        if (!dietAssessment.passed) {
          throw new CommercePolicyRejectedError(
            dietAssessment.failureReason ?? 'Dish violates user diet preference.',
            dietAssessment.failureCode ?? 'DIET_INCOMPATIBLE'
          );
        }

        const allergenAssessment = evaluateDishAllergens(allergenState, toPolicyDish(dishRow));
        if (!allergenAssessment.passed) {
          throw new CommercePolicyRejectedError(
            allergenAssessment.failureReason ?? 'Dish violates allergen safety policy.',
            allergenAssessment.failureCode ?? 'ALLERGEN_MATCH'
          );
        }

        let targetCartId: string;

        if (!existingCart) {
          const [createdCart] = await tx
            .insert(carts)
            .values({
              userId,
              restaurantId: restaurantRow.id,
              conversationalMaxTotal: effectiveConstraints.maxTotal,
              conversationalMaxEta: effectiveConstraints.maxEtaMinutes,
              conversationalExcludeAllergens: effectiveConstraints.excludeAllergens,
            })
            .returning();
          targetCartId = createdCart.id;
        } else if (existingCart.restaurantId !== restaurantRow.id) {
          if (!replaceCart) {
            throw new CommerceConflictError(
              `Your cart already contains items from restaurant "${existingCart.restaurantId}". Set replace_cart=true to replace it.`,
              'CART_RESTAURANT_CONFLICT',
              {
                currentRestaurantId: existingCart.restaurantId,
                requestedRestaurantId: restaurantRow.id,
              }
            );
          }

          await tx.delete(cartItems).where(eq(cartItems.cartId, existingCart.id));
          await tx
            .update(carts)
            .set({
              restaurantId: restaurantRow.id,
              conversationalMaxTotal: effectiveConstraints.maxTotal,
              conversationalMaxEta: effectiveConstraints.maxEtaMinutes,
              conversationalExcludeAllergens: effectiveConstraints.excludeAllergens,
              updatedAt: new Date(),
            })
            .where(eq(carts.id, existingCart.id));
          targetCartId = existingCart.id;
        } else {
          targetCartId = existingCart.id;
          // Revalidate any existing cart items against current diet/allergens/availability
          const existingJoined = await tx
            .select({ cartItem: cartItems, dish: dishes })
            .from(cartItems)
            .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
            .where(eq(cartItems.cartId, existingCart.id));

          for (const existing of existingJoined) {
            const dCheck = evaluateDishDiet(
              userDiet,
              existing.dish.vegType,
              existing.dish.jainFriendly
            );
            if (!dCheck.passed) {
              throw new CommercePolicyRejectedError(
                `Existing cart dish "${existing.dish.name}" no longer matches your diet: ${dCheck.failureReason}`,
                dCheck.failureCode ?? 'DIET_INCOMPATIBLE'
              );
            }
            const aCheck = evaluateDishAllergens(allergenState, toPolicyDish(existing.dish));
            if (!aCheck.passed) {
              throw new CommercePolicyRejectedError(
                `Existing cart dish "${existing.dish.name}" violates allergen rules: ${aCheck.failureReason}`,
                aCheck.failureCode ?? 'ALLERGEN_MATCH'
              );
            }
          }
        }

        const [existingItem] = await tx
          .select()
          .from(cartItems)
          .where(and(eq(cartItems.cartId, targetCartId), eq(cartItems.dishId, dishId)))
          .limit(1);

        const nextQty =
          mode === 'add' ? (existingItem?.quantity ?? 0) + input.quantity : input.quantity;

        if (nextQty < 1 || nextQty > 20) {
          throw new CommerceValidationError(
            `Resulting quantity (${nextQty}) must be between 1 and 20.`,
            'QUANTITY_OUT_OF_RANGE'
          );
        }

        if (existingItem) {
          await tx
            .update(cartItems)
            .set({
              quantity: nextQty,
              updatedAt: new Date(),
            })
            .where(eq(cartItems.id, existingItem.id));
        } else {
          await tx.insert(cartItems).values({
            cartId: targetCartId,
            dishId,
            quantity: nextQty,
          });
        }

        await tx
          .update(carts)
          .set({
            conversationalMaxTotal: effectiveConstraints.maxTotal,
            conversationalMaxEta: effectiveConstraints.maxEtaMinutes,
            conversationalExcludeAllergens: effectiveConstraints.excludeAllergens,
            updatedAt: new Date(),
          })
          .where(eq(carts.id, targetCartId));

        await invalidateActiveConfirmations(txDb, userId);
        const hydrated = await loadHydratedCart(txDb, userId);
        return buildCartDTO(
          userId,
          profile.city,
          { lat: profile.lat, lng: profile.lng },
          hydrated.cartRow,
          hydrated.restaurantRow,
          hydrated.joinedItems
        );
      });
    },

    async removeCartItem(userId: string, dishId: string): Promise<CartDTO> {
      return this.mutateCartItem(userId, {
        dishId,
        quantity: 0,
        mode: 'set',
      });
    },

    async clearCart(userId: string): Promise<CartDTO> {
      const db = getDb();
      return db.transaction(async (tx) => {
        const txDb = tx as unknown as TwiggyDatabase;
        const profile = await loadUserProfile(txDb, userId);
        await tx.delete(carts).where(eq(carts.userId, userId));
        await invalidateActiveConfirmations(txDb, userId);
        return buildCartDTO(
          userId,
          profile.city,
          { lat: profile.lat, lng: profile.lng },
          undefined,
          undefined,
          []
        );
      });
    },

    async resetCartConstraints(userId: string, retainedAllergens?: string[]): Promise<CartDTO> {
      const db = getDb();
      return db.transaction(async (tx) => {
        const txDb = tx as unknown as TwiggyDatabase;
        const profile = await loadUserProfile(txDb, userId);
        await tx
          .update(carts)
          .set({
            conversationalMaxTotal: null,
            conversationalMaxEta: null,
            conversationalExcludeAllergens: retainedAllergens ? [...retainedAllergens] : [],
            updatedAt: new Date(),
          })
          .where(eq(carts.userId, userId));
        await invalidateActiveConfirmations(txDb, userId);
        const hydrated = await loadHydratedCart(txDb, userId);
        return buildCartDTO(
          userId,
          profile.city,
          { lat: profile.lat, lng: profile.lng },
          hydrated.cartRow,
          hydrated.restaurantRow,
          hydrated.joinedItems
        );
      });
    },

    async previewOrder(
      userId: string,
      rawPayload?: OrderPreviewRequestPayload | null
    ): Promise<OrderPreviewResponse> {
      const suppliedConstraints = parsePreviewConstraints(rawPayload);
      const explicitUserReset = parsePreviewExplicitReset(rawPayload);
      const strictDiet =
        rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
          ? (rawPayload as { strictDiet?: string; strict_diet?: string }).strictDiet ??
            (rawPayload as { strict_diet?: string }).strict_diet
          : undefined;
      const db = getDb();

      return db.transaction(async (tx) => {
        const txDb = tx as unknown as TwiggyDatabase;
        const { profile, cartRow, restaurantRow, joinedItems } = await loadHydratedCart(
          txDb,
          userId
        );

        if (!cartRow || !restaurantRow || joinedItems.length === 0) {
          throw new CommerceValidationError(
            'Your cart is empty. Add items before previewing an order.',
            'EMPTY_CART'
          );
        }

        if (!restaurantRow.isOpen) {
          throw new CommerceConflictError(
            `Restaurant "${restaurantRow.name}" (${restaurantRow.id}) is closed and cannot fulfill orders.`,
            'RESTAURANT_CLOSED'
          );
        }

        const storedConstraints: ConversationalConstraints = {
          maxTotal: cartRow.conversationalMaxTotal ?? null,
          maxEtaMinutes: cartRow.conversationalMaxEta ?? null,
          excludeAllergens: [...(cartRow.conversationalExcludeAllergens ?? [])],
        };

        const convConstraints = mergeConversationalConstraints(
          storedConstraints,
          suppliedConstraints,
          { source: 'user', explicitUserReset }
        );

        const effectiveProfile = {
          ...toPolicyUser(profile),
          diet: resolveEffectiveStrictDiet(profile.diet, strictDiet),
        };

        let cartEvaluation;
        try {
          cartEvaluation = evaluateCartPolicy({
            user: effectiveProfile,
            restaurant: toPolicyRestaurant(restaurantRow),
            items: joinedItems.map(({ cartItem, dish }) => ({
              dish: toPolicyDish(dish),
              quantity: cartItem.quantity,
            })),
            conversation: convConstraints,
          });
        } catch (error) {
          if (error instanceof PolicyValidationError) {
            throw new CommerceValidationError(error.message, error.code);
          }
          throw error;
        }

        if (!cartEvaluation.eligible) {
          const primaryFailure = cartEvaluation.failures[0];
          throw new CommercePolicyRejectedError(
            primaryFailure?.message ?? 'Cart failed deterministic order policy validation.',
            primaryFailure?.code ?? 'POLICY_REJECTED',
            { failures: cartEvaluation.failures }
          );
        }

        const allergenState = combineAllergenDeclarations(
          profile.allergens,
          convConstraints.excludeAllergens
        );
        const now = new Date();
        const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);
        const confirmationId = generateConfirmationId();

        const sortedItems: SafetyReceiptItem[] = joinedItems
          .map(({ cartItem, dish }) => ({
            dishId: dish.id,
            name: dish.name,
            vegType: dish.vegType,
            jainFriendly: dish.jainFriendly,
            allergens: [...dish.allergens],
            unitPrice: dish.price,
            quantity: cartItem.quantity,
            lineTotal: dish.price * cartItem.quantity,
            prepMinutes: dish.prepMinutes,
          }))
          .sort((a, b) => a.dishId.localeCompare(b.dishId));

        const acknowledgementReasons: string[] = [];
        if (cartEvaluation.budget.requiresProfileBudgetAcknowledgement) {
          acknowledgementReasons.push(
            `Order total ₹${cartEvaluation.totalAmount} exceeds your saved profile budget of ₹${cartEvaluation.budget.profileBudget}.`
          );
        }
        if (cartEvaluation.budget.requiresHighValueAcknowledgement) {
          acknowledgementReasons.push(
            `Order total ₹${cartEvaluation.totalAmount} exceeds ₹2,000 and requires additional explicit confirmation.`
          );
        }

        const missingAllergenWarnings = Array.from(
          new Set(
            cartEvaluation.itemResults.flatMap((res) =>
              res.allergens.missingAllergenMetadata ? res.allergens.limitations : []
            )
          )
        );

        const safetyReceipt = buildSafetyReceipt({
          generatedAt: now.toISOString(),
          userDiet: normalizeDietPreference(profile.diet),
          allergenState,
          conversationalExcludeAllergens: convConstraints.excludeAllergens ?? [],
          missingAllergenWarnings,
          restaurant: {
            id: restaurantRow.id,
            name: restaurantRow.name,
            isOpen: restaurantRow.isOpen,
            openHours: restaurantRow.openHours,
          },
          items: sortedItems,
          budget: cartEvaluation.budget,
          acknowledgementReasons,
          eta: cartEvaluation.eta,
          confirmationId,
          expiresAt: expiresAt.toISOString(),
        });

        const resolvedUserCoords = resolveSafeCartUserCoords(
          profile.city,
          profile.lat,
          profile.lng
        );

        const snapshotHash = computeCartSnapshotHash({
          userId,
          restaurantId: restaurantRow.id,
          restaurantName: restaurantRow.name,
          restaurantCity: restaurantRow.city,
          restaurantLat: restaurantRow.lat,
          restaurantLng: restaurantRow.lng,
          restaurantOpenHours: restaurantRow.openHours,
          items: sortedItems.map((i) => ({
            dishId: i.dishId,
            name: i.name,
            vegType: i.vegType,
            jainFriendly: i.jainFriendly,
            allergens: [...i.allergens],
            quantity: i.quantity,
            unitPrice: i.unitPrice,
            lineTotal: i.lineTotal,
            prepMinutes: i.prepMinutes,
          })),
          subtotalAmount: cartEvaluation.totalAmount,
          totalAmount: cartEvaluation.totalAmount,
          estimatedEtaMinutes: cartEvaluation.eta.estimatedMinutes,
          maxPrepMinutes: cartEvaluation.eta.maxPrepMinutes,
          etaDistanceKm: cartEvaluation.eta.distanceKm,
          deliveryAddress: profile.deliveryAddress,
          city: profile.city,
          userLat: resolvedUserCoords.lat,
          userLng: resolvedUserCoords.lng,
          diet: profile.diet,
          profileDefaultBudget: profile.defaultBudget ?? null,
          profileAllergens: [...profile.allergens],
          canonicalAllergens: allergenState.canonicalExcluded,
          conversationalExcludeAllergens: convConstraints.excludeAllergens ?? [],
          conversationalMaxTotal: convConstraints.maxTotal ?? null,
          conversationalMaxEta: convConstraints.maxEtaMinutes ?? null,
          requiresAcknowledgement: cartEvaluation.budget.requiresAdditionalAcknowledgement,
        });

        await invalidateActiveConfirmations(txDb, userId);

        await tx.insert(orderPreviewConfirmations).values({
          id: confirmationId,
          userId,
          cartId: cartRow.id,
          restaurantId: restaurantRow.id,
          cartSnapshotHash: snapshotHash,
          itemsSnapshot: sortedItems as unknown[],
          subtotalAmount: cartEvaluation.totalAmount,
          totalAmount: cartEvaluation.totalAmount,
          estimatedEtaMinutes: cartEvaluation.eta.estimatedMinutes,
          requiresAcknowledgement: cartEvaluation.budget.requiresAdditionalAcknowledgement,
          requiresProfileBudgetAck:
            cartEvaluation.budget.requiresProfileBudgetAcknowledgement,
          requiresHighValueAck: cartEvaluation.budget.requiresHighValueAcknowledgement,
          conversationalMaxTotal: convConstraints.maxTotal ?? null,
          conversationalMaxEta: convConstraints.maxEtaMinutes ?? null,
          conversationalExcludeAllergens: convConstraints.excludeAllergens ?? [],
          deliveryAddress: profile.deliveryAddress,
          safetyReceipt: safetyReceipt as unknown as Record<string, unknown>,
          expiresAt,
        });

        return {
          confirmation_id: confirmationId,
          expires_at: expiresAt.toISOString(),
          requires_acknowledgement: cartEvaluation.budget.requiresAdditionalAcknowledgement,
          acknowledgement_reasons: acknowledgementReasons,
          subtotal: cartEvaluation.totalAmount,
          total: cartEvaluation.totalAmount,
          estimated_eta: cartEvaluation.eta,
          restaurant: {
            id: restaurantRow.id,
            name: restaurantRow.name,
            city: restaurantRow.city,
            cuisine: restaurantRow.cuisine,
            isOpen: restaurantRow.isOpen,
            openHours: restaurantRow.openHours,
          },
          delivery_address: profile.deliveryAddress,
          items: sortedItems,
          safety_receipt: safetyReceipt,
        };
      });
    },

    async placeOrder(
      userId: string,
      rawPayload: PlaceOrderRequestPayload
    ): Promise<OrderDTO> {
      if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
        throw new CommerceValidationError('Request body must be a JSON object.');
      }

      const confirmationId =
        typeof rawPayload.confirmation_id === 'string'
          ? rawPayload.confirmation_id.trim()
          : '';
      if (!confirmationId) {
        throw new CommerceValidationError(
          'confirmation_id is required. Generate a preview before placing an order.',
          'MISSING_CONFIRMATION_ID'
        );
      }

      if (
        rawPayload.acknowledge !== undefined &&
        typeof rawPayload.acknowledge !== 'boolean'
      ) {
        throw new CommerceValidationError('acknowledge must be a boolean.');
      }
      const acknowledge = rawPayload.acknowledge === true;

      const db = getDb();
      return db.transaction(async (tx) => {
        const txDb = tx as unknown as TwiggyDatabase;

        // Lock confirmation row FOR UPDATE so concurrent requests serialize cleanly in PostgreSQL.
        const [confirmation] = await tx
          .select()
          .from(orderPreviewConfirmations)
          .where(eq(orderPreviewConfirmations.id, confirmationId))
          .for('update');

        if (!confirmation) {
          throw new CommerceNotFoundError(
            'Order confirmation not found.',
            'CONFIRMATION_NOT_FOUND'
          );
        }

        if (confirmation.userId !== userId) {
          throw new CommerceForbiddenError(
            'This confirmation belongs to another user.',
            'CONFIRMATION_USER_MISMATCH'
          );
        }

        if (confirmation.consumedAt !== null) {
          throw new CommerceConflictError(
            'Order confirmation has already been used.',
            'CONFIRMATION_ALREADY_USED'
          );
        }

        if (confirmation.invalidatedAt !== null) {
          throw new CommerceConflictError(
            'Order confirmation was invalidated after the cart changed. Request a new preview.',
            'CONFIRMATION_INVALIDATED'
          );
        }

        const now = new Date();
        if (confirmation.expiresAt.getTime() <= now.getTime()) {
          throw new CommerceError(
            410,
            'CONFIRMATION_EXPIRED',
            'Order confirmation expired (valid for 5 minutes). Please preview again.'
          );
        }

        const { profile, cartRow, restaurantRow, joinedItems } = await loadHydratedCart(
          txDb,
          userId
        );

        if (!cartRow || !restaurantRow || joinedItems.length === 0) {
          throw new CommerceConflictError(
            'Cart is empty or changed since preview.',
            'CART_MODIFIED_SINCE_PREVIEW'
          );
        }

        if (cartRow.restaurantId !== confirmation.restaurantId) {
          throw new CommerceConflictError(
            'Cart restaurant changed since preview. Request a new preview.',
            'CART_MODIFIED_SINCE_PREVIEW'
          );
        }

        if (!restaurantRow.isOpen) {
          throw new CommerceConflictError(
            `Restaurant "${restaurantRow.name}" is now closed.`,
            'RESTAURANT_CLOSED'
          );
        }

        const convConstraints: ConversationalConstraints = {
          maxTotal: confirmation.conversationalMaxTotal,
          maxEtaMinutes: confirmation.conversationalMaxEta,
          excludeAllergens: confirmation.conversationalExcludeAllergens,
        };

        let cartEvaluation;
        try {
          cartEvaluation = evaluateCartPolicy({
            user: toPolicyUser(profile),
            restaurant: toPolicyRestaurant(restaurantRow),
            items: joinedItems.map(({ cartItem, dish }) => ({
              dish: toPolicyDish(dish),
              quantity: cartItem.quantity,
            })),
            conversation: convConstraints,
          });
        } catch (error) {
          if (error instanceof PolicyValidationError) {
            throw new CommerceValidationError(error.message, error.code);
          }
          throw error;
        }

        if (!cartEvaluation.eligible) {
          const firstFailure = cartEvaluation.failures[0];
          throw new CommercePolicyRejectedError(
            firstFailure?.message ?? 'Cart failed safety revalidation at order placement.',
            firstFailure?.code ?? 'POLICY_REJECTED',
            { failures: cartEvaluation.failures }
          );
        }

        const allergenState = combineAllergenDeclarations(
          profile.allergens,
          convConstraints.excludeAllergens
        );

        const resolvedUserCoords = resolveSafeCartUserCoords(
          profile.city,
          profile.lat,
          profile.lng
        );

        const currentSnapshotHash = computeCartSnapshotHash({
          userId,
          restaurantId: restaurantRow.id,
          restaurantName: restaurantRow.name,
          restaurantCity: restaurantRow.city,
          restaurantLat: restaurantRow.lat,
          restaurantLng: restaurantRow.lng,
          restaurantOpenHours: restaurantRow.openHours,
          items: joinedItems.map(({ cartItem, dish }) => ({
            dishId: dish.id,
            name: dish.name,
            vegType: dish.vegType,
            jainFriendly: dish.jainFriendly,
            allergens: [...dish.allergens],
            quantity: cartItem.quantity,
            unitPrice: dish.price,
            lineTotal: dish.price * cartItem.quantity,
            prepMinutes: dish.prepMinutes,
          })),
          subtotalAmount: cartEvaluation.totalAmount,
          totalAmount: cartEvaluation.totalAmount,
          estimatedEtaMinutes: cartEvaluation.eta.estimatedMinutes,
          maxPrepMinutes: cartEvaluation.eta.maxPrepMinutes,
          etaDistanceKm: cartEvaluation.eta.distanceKm,
          deliveryAddress: profile.deliveryAddress,
          city: profile.city,
          userLat: resolvedUserCoords.lat,
          userLng: resolvedUserCoords.lng,
          diet: profile.diet,
          profileDefaultBudget: profile.defaultBudget ?? null,
          profileAllergens: [...profile.allergens],
          canonicalAllergens: allergenState.canonicalExcluded,
          conversationalExcludeAllergens: convConstraints.excludeAllergens ?? [],
          conversationalMaxTotal: convConstraints.maxTotal ?? null,
          conversationalMaxEta: convConstraints.maxEtaMinutes ?? null,
          requiresAcknowledgement: cartEvaluation.budget.requiresAdditionalAcknowledgement,
        });

        if (
          currentSnapshotHash !== confirmation.cartSnapshotHash ||
          cartEvaluation.totalAmount !== confirmation.totalAmount ||
          cartEvaluation.eta.estimatedMinutes !== confirmation.estimatedEtaMinutes ||
          profile.deliveryAddress !== confirmation.deliveryAddress
        ) {
          throw new CommerceConflictError(
            'Cart, delivery details, ETA, or catalog pricing changed since preview. Request a new preview.',
            'CART_MODIFIED_SINCE_PREVIEW'
          );
        }

        const requiresAck =
          confirmation.requiresAcknowledgement ||
          cartEvaluation.budget.requiresAdditionalAcknowledgement;

        if (requiresAck && !acknowledge) {
          throw new CommerceConflictError(
            'Explicit acknowledgement (acknowledge=true) is required because the order exceeds your saved profile budget or ₹2,000.',
            'ACKNOWLEDGEMENT_REQUIRED'
          );
        }

        // Atomically consume confirmation (guarded WHERE consumed_at IS NULL)
        const [consumed] = await tx
          .update(orderPreviewConfirmations)
          .set({ consumedAt: now })
          .where(
            and(
              eq(orderPreviewConfirmations.id, confirmationId),
              isNull(orderPreviewConfirmations.consumedAt),
              isNull(orderPreviewConfirmations.invalidatedAt)
            )
          )
          .returning();

        if (!consumed) {
          throw new CommerceConflictError(
            'Order confirmation has already been consumed.',
            'CONFIRMATION_ALREADY_USED'
          );
        }

        const [createdOrder] = await tx
          .insert(orders)
          .values({
            userId,
            restaurantId: restaurantRow.id,
            restaurantName: restaurantRow.name,
            confirmationId,
            status: 'PLACED',
            subtotalAmount: cartEvaluation.totalAmount,
            totalAmount: cartEvaluation.totalAmount,
            estimatedEtaMinutes: cartEvaluation.eta.estimatedMinutes,
            deliveryAddress: profile.deliveryAddress,
            city: profile.city,
            acknowledged: acknowledge,
            requiresAcknowledgement: requiresAck,
            safetyReceipt: confirmation.safetyReceipt,
            placedAt: now,
            updatedAt: now,
          })
          .returning();

        const sortedItems = [...joinedItems].sort((a, b) =>
          a.dish.id.localeCompare(b.dish.id)
        );

        const insertedItems = await tx
          .insert(orderItems)
          .values(
            sortedItems.map(({ cartItem, dish }) => ({
              orderId: createdOrder.id,
              dishId: dish.id,
              dishName: dish.name,
              vegType: dish.vegType,
              jainFriendly: dish.jainFriendly,
              allergensSnapshot: [...dish.allergens],
              unitPrice: dish.price,
              quantity: cartItem.quantity,
              lineTotal: dish.price * cartItem.quantity,
              prepMinutes: dish.prepMinutes,
            }))
          )
          .returning();

        const insertedHistory = await tx
          .insert(orderStatusHistory)
          .values({
            orderId: createdOrder.id,
            status: 'PLACED',
            note: 'Order placed after preview verification and confirmation.',
            actor: 'user',
            changedAt: now,
          })
          .returning();

        // Clear active cart after successful placement
        await tx.delete(carts).where(eq(carts.id, cartRow.id));

        return toOrderDTO(createdOrder, insertedItems, insertedHistory);
      });
    },

    async listOrders(userId: string): Promise<OrderDTO[]> {
      const db = getDb();
      const orderRows = await db
        .select()
        .from(orders)
        .where(eq(orders.userId, userId))
        .orderBy(desc(orders.placedAt));

      if (orderRows.length === 0) {
        return [];
      }

      const orderIds = orderRows.map((o) => o.id);
      const [itemRows, historyRows] = await Promise.all([
        db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds)),
        db
          .select()
          .from(orderStatusHistory)
          .where(inArray(orderStatusHistory.orderId, orderIds))
          .orderBy(asc(orderStatusHistory.changedAt)),
      ]);

      return orderRows.map((orderRow) =>
        toOrderDTO(
          orderRow,
          itemRows.filter((item) => item.orderId === orderRow.id),
          historyRows.filter((h) => h.orderId === orderRow.id)
        )
      );
    },

    async getOrder(userId: string, orderId: string): Promise<OrderDTO> {
      const validOrderId = assertValidUuid(orderId, 'orderId');
      const db = getDb();
      const [orderRow] = await db
        .select()
        .from(orders)
        .where(eq(orders.id, validOrderId))
        .limit(1);

      if (!orderRow) {
        throw new CommerceNotFoundError('Order not found.', 'ORDER_NOT_FOUND');
      }

      if (orderRow.userId !== userId) {
        throw new CommerceForbiddenError(
          'Cannot access another user order.',
          'ORDER_FORBIDDEN'
        );
      }

      const [itemRows, historyRows] = await Promise.all([
        db.select().from(orderItems).where(eq(orderItems.orderId, validOrderId)),
        db
          .select()
          .from(orderStatusHistory)
          .where(eq(orderStatusHistory.orderId, validOrderId))
          .orderBy(asc(orderStatusHistory.changedAt)),
      ]);

      return toOrderDTO(orderRow, itemRows, historyRows);
    },

    async cancelOrder(
      userId: string,
      orderId: string,
      note?: string
    ): Promise<OrderDTO> {
      const validOrderId = assertValidUuid(orderId, 'orderId');
      const db = getDb();

      return db.transaction(async (tx) => {
        const [orderRow] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, validOrderId))
          .for('update');

        if (!orderRow) {
          throw new CommerceNotFoundError('Order not found.', 'ORDER_NOT_FOUND');
        }

        if (orderRow.userId !== userId) {
          throw new CommerceForbiddenError(
            'Cannot cancel another user order.',
            'ORDER_FORBIDDEN'
          );
        }

        const currentStatus = orderRow.status as OrderLifecycleStatus;
        if (!canCancelOrderStatus(currentStatus)) {
          throw new CommerceConflictError(
            `Order in status "${currentStatus}" can no longer be cancelled.`,
            'ORDER_NOT_CANCELLABLE'
          );
        }

        const now = new Date();
        const [updated] = await tx
          .update(orders)
          .set({
            status: 'CANCELLED',
            cancelledAt: now,
            updatedAt: now,
          })
          .where(eq(orders.id, validOrderId))
          .returning();

        await tx.insert(orderStatusHistory).values({
          orderId: validOrderId,
          status: 'CANCELLED',
          note: note?.trim() || 'Cancelled by authenticated user.',
          actor: 'user',
          changedAt: now,
        });

        const [itemRows, historyRows] = await Promise.all([
          tx.select().from(orderItems).where(eq(orderItems.orderId, validOrderId)),
          tx
            .select()
            .from(orderStatusHistory)
            .where(eq(orderStatusHistory.orderId, validOrderId))
            .orderBy(asc(orderStatusHistory.changedAt)),
        ]);

        return toOrderDTO(updated, itemRows, historyRows);
      });
    },

    async advanceOrderStatus(
      userId: string,
      orderId: string,
      note?: string
    ): Promise<OrderDTO> {
      const validOrderId = assertValidUuid(orderId, 'orderId');
      const db = getDb();

      return db.transaction(async (tx) => {
        const [orderRow] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, validOrderId))
          .for('update');

        if (!orderRow) {
          throw new CommerceNotFoundError('Order not found.', 'ORDER_NOT_FOUND');
        }

        if (orderRow.userId !== userId) {
          throw new CommerceForbiddenError(
            'Cannot update another user order.',
            'ORDER_FORBIDDEN'
          );
        }

        const currentStatus = orderRow.status as OrderLifecycleStatus;
        const nextStatus = getNextOrderLifecycleStatus(currentStatus);
        const now = new Date();

        const [updated] = await tx
          .update(orders)
          .set({
            status: nextStatus,
            updatedAt: now,
          })
          .where(eq(orders.id, validOrderId))
          .returning();

        await tx.insert(orderStatusHistory).values({
          orderId: validOrderId,
          status: nextStatus,
          note: note?.trim() || `Order transitioned from ${currentStatus} to ${nextStatus}.`,
          actor: 'simulator',
          changedAt: now,
        });

        const [itemRows, historyRows] = await Promise.all([
          tx.select().from(orderItems).where(eq(orderItems.orderId, validOrderId)),
          tx
            .select()
            .from(orderStatusHistory)
            .where(eq(orderStatusHistory.orderId, validOrderId))
            .orderBy(asc(orderStatusHistory.changedAt)),
        ]);

        return toOrderDTO(updated, itemRows, historyRows);
      });
    },
  };
}

export { getDefaultCoordinatesForCity };
