import crypto from 'node:crypto';
import {
  buildRestaurantMenu,
  buildSafetyReceipt,
  canCancelOrderStatus,
  CommerceConflictError,
  CommerceError,
  CommerceForbiddenError,
  CommerceNotFoundError,
  CommercePolicyRejectedError,
  CommerceValidationError,
  computeCartSnapshotHash,
  CONFIRMATION_TTL_MS,
  discoverRestaurantsAndDishes,
  generateConfirmationId,
  getNextOrderLifecycleStatus,
  type CommerceStore,
  type MutateCartItemInput,
} from '../../backend/commerce/index.ts';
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
} from '../../backend/policy/index.ts';
import type {
  CartDTO,
  CartItemDTO,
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
import type { InMemoryAuthStore } from './inMemoryAuthStore.ts';

interface StoredCart {
  cartId: string;
  userId: string;
  restaurantId: string;
  items: Map<string, number>;
  constraints: {
    maxTotal: number | null;
    maxEtaMinutes: number | null;
    excludeAllergens: string[];
  };
  updatedAt: string;
}

interface StoredConfirmation {
  id: string;
  userId: string;
  cartId: string;
  restaurantId: string;
  cartSnapshotHash: string;
  subtotalAmount: number;
  totalAmount: number;
  estimatedEtaMinutes: number;
  deliveryAddress: string;
  requiresAcknowledgement: boolean;
  conversationalMaxTotal: number | null;
  conversationalMaxEta: number | null;
  conversationalExcludeAllergens: string[];
  safetyReceipt: SafetyReceipt;
  expiresAt: Date;
  consumedAt: Date | null;
  invalidatedAt: Date | null;
}

export class InMemoryCommerceStore implements CommerceStore {
  readonly restaurants = new Map<string, PolicyRestaurantInput>();
  readonly dishes = new Map<string, PolicyDishInput>();
  readonly carts = new Map<string, StoredCart>();
  readonly confirmations = new Map<string, StoredConfirmation>();
  readonly orders = new Map<string, OrderDTO>();

  constructor(
    private readonly authStore: InMemoryAuthStore,
    seedRestaurants: PolicyRestaurantInput[] = [],
    seedDishes: PolicyDishInput[] = []
  ) {
    for (const r of seedRestaurants) {
      this.restaurants.set(r.id, { ...r });
    }
    for (const d of seedDishes) {
      this.dishes.set(d.id, { ...d, allergens: d.allergens ? [...d.allergens] : d.allergens });
    }
  }

  private getPolicyUser(userId: string): PolicyUserContext {
    const p = this.authStore.profiles.get(userId);
    if (!p) {
      throw new CommerceNotFoundError('Authenticated user profile not found.', 'PROFILE_NOT_FOUND');
    }
    return {
      userId: p.userId,
      city: p.city,
      lat: p.lat,
      lng: p.lng,
      diet: p.diet,
      allergens: [...p.allergens],
      defaultBudget: p.defaultBudget ?? null,
    };
  }

  private buildCartDto(userId: string): CartDTO {
    const user = this.getPolicyUser(userId);
    const cart = this.carts.get(userId);
    if (!cart || cart.items.size === 0) {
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

    const restaurant = this.restaurants.get(cart.restaurantId);
    if (!restaurant) {
      throw new CommerceNotFoundError('Cart restaurant not found.');
    }

    const items: CartItemDTO[] = Array.from(cart.items.entries())
      .map(([dishId, quantity]) => {
        const dish = this.dishes.get(dishId)!;
        return {
          dishId: dish.id,
          name: dish.name,
          vegType: dish.veg_type,
          jainFriendly: dish.jain_friendly,
          allergens: Array.isArray(dish.allergens) ? [...dish.allergens] : [],
          unitPrice: dish.price,
          quantity,
          lineTotal: dish.price * quantity,
          prepMinutes: dish.prep_minutes,
          rating: dish.rating,
        };
      })
      .sort((a, b) => a.dishId.localeCompare(b.dishId));

    const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
    const itemCount = items.reduce((s, i) => s + i.quantity, 0);
    let estimatedEta;
    try {
      const dest =
        user.lat == null && user.lng == null
          ? getDefaultCoordinatesForCity(user.city)
          : user.lat == null || user.lng == null
            ? (() => {
                throw new PolicyValidationError(
                  'Both user lat and lng must be provided together.',
                  'INVALID_COORDINATES'
                );
              })()
            : validateCoordinates({ lat: user.lat, lng: user.lng }, 'User coordinates');
      estimatedEta = estimateEtaMinutes({
        prepMinutesList: items.map((i) => i.prepMinutes),
        origin: { lat: restaurant.lat, lng: restaurant.lng },
        destination: dest,
      });
    } catch (error) {
      if (error instanceof PolicyValidationError) {
        throw new CommerceValidationError(error.message, error.code);
      }
      throw error;
    }

    return {
      cartId: cart.cartId,
      userId,
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        isOpen: restaurant.is_open,
        openHours: restaurant.open_hours,
        lat: restaurant.lat,
        lng: restaurant.lng,
      },
      items,
      itemCount,
      subtotal,
      estimatedEta,
      constraints: {
        maxTotal: cart.constraints.maxTotal,
        maxEtaMinutes: cart.constraints.maxEtaMinutes,
        excludeAllergens: [...cart.constraints.excludeAllergens],
      },
      updatedAt: cart.updatedAt,
    };
  }

  private invalidateConfirmations(userId: string): void {
    const now = new Date();
    for (const conf of this.confirmations.values()) {
      if (conf.userId === userId && conf.consumedAt === null && conf.invalidatedAt === null) {
        conf.invalidatedAt = now;
      }
    }
  }

  async discoverRestaurants(
    userId: string,
    options: DiscoveryQueryOptions = {}
  ): Promise<RestaurantDiscoveryResponse> {
    const user = this.getPolicyUser(userId);
    try {
      return discoverRestaurantsAndDishes(
        user,
        Array.from(this.restaurants.values()),
        Array.from(this.dishes.values()),
        options
      );
    } catch (error) {
      if (error instanceof PolicyValidationError) {
        throw new CommerceValidationError(error.message, error.code);
      }
      throw error;
    }
  }

  async getRestaurantMenu(
    userId: string,
    restaurantId: string,
    conversationalExcludeAllergens?: string[]
  ): Promise<RestaurantMenuResponse> {
    const user = this.getPolicyUser(userId);
    const restaurant = this.restaurants.get(restaurantId.trim());
    if (!restaurant) {
      throw new CommerceNotFoundError(`Restaurant "${restaurantId}" not found.`, 'RESTAURANT_NOT_FOUND');
    }
    const restDishes = Array.from(this.dishes.values()).filter(
      (d) => d.restaurant_id === restaurant.id
    );
    try {
      return buildRestaurantMenu(user, restaurant, restDishes, conversationalExcludeAllergens);
    } catch (error) {
      if (error instanceof PolicyValidationError) {
        throw new CommerceValidationError(error.message, error.code);
      }
      throw error;
    }
  }

  async getCart(userId: string): Promise<CartDTO> {
    return this.buildCartDto(userId);
  }

  async mutateCartItem(userId: string, input: MutateCartItemInput): Promise<CartDTO> {
    const user = this.getPolicyUser(userId);
    const dishId = typeof input.dishId === 'string' ? input.dishId.trim() : '';
    if (!dishId) {
      throw new CommerceValidationError('dish_id is required.', 'MISSING_DISH_ID');
    }

    const mode = input.mode ?? 'add';
    if (mode !== 'add' && mode !== 'set') {
      throw new CommerceValidationError('mode must be either "add" or "set".', 'INVALID_CART_MODE');
    }

    if (typeof input.quantity !== 'number' || !Number.isInteger(input.quantity)) {
      throw new CommerceValidationError('quantity must be a whole integer.', 'INVALID_QUANTITY');
    }
    if (mode === 'add' && (input.quantity < 1 || input.quantity > 20)) {
      throw new CommerceValidationError('For mode="add", quantity must be between 1 and 20.', 'QUANTITY_OUT_OF_RANGE');
    }
    if (mode === 'set' && (input.quantity < 0 || input.quantity > 20)) {
      throw new CommerceValidationError('For mode="set", quantity must be between 0 and 20.', 'QUANTITY_OUT_OF_RANGE');
    }

    const dish = this.dishes.get(dishId);
    if (!dish) {
      throw new CommerceNotFoundError(`Dish "${dishId}" not found.`, 'DISH_NOT_FOUND');
    }
    const restaurant = this.restaurants.get(dish.restaurant_id);
    if (!restaurant) {
      throw new CommerceNotFoundError('Restaurant not found.', 'RESTAURANT_NOT_FOUND');
    }
    if (!restaurant.is_open) {
      throw new CommerceConflictError(`Restaurant "${restaurant.name}" is closed.`, 'RESTAURANT_CLOSED');
    }
    if (restaurant.city.trim().toLowerCase() !== user.city.trim().toLowerCase()) {
      throw new CommercePolicyRejectedError('Restaurant city mismatch.', 'CITY_MISMATCH');
    }

    const explicitUserReset = input.explicitUserReset === true;
    let incomingConv;
    try {
      incomingConv = normalizeConversationalConstraints(input.constraints);
    } catch (error) {
      if (error instanceof PolicyValidationError) {
        throw new CommerceValidationError(error.message, error.code);
      }
      throw error;
    }

    const existingCart = this.carts.get(userId);
    const storedConv: ConversationalConstraints = existingCart
      ? existingCart.constraints
      : { maxTotal: null, maxEtaMinutes: null, excludeAllergens: [] };
    const effectiveConv = mergeConversationalConstraints(storedConv, incomingConv, {
      source: 'user',
      explicitUserReset,
    });
    const allergenState = combineAllergenDeclarations(
      user.allergens,
      effectiveConv.excludeAllergens
    );

    if (mode === 'set' && input.quantity === 0) {
      if (existingCart) {
        existingCart.items.delete(dishId);
        if (existingCart.items.size === 0) {
          this.carts.delete(userId);
        } else {
          for (const existingDishId of existingCart.items.keys()) {
            const existingDish = this.dishes.get(existingDishId)!;
            const dRes = evaluateDishDiet(user.diet, existingDish.veg_type, existingDish.jain_friendly);
            if (!dRes.passed) {
              throw new CommercePolicyRejectedError('Remaining item failed diet check.', 'DIET_INCOMPATIBLE');
            }
            const aRes = evaluateDishAllergens(allergenState, existingDish);
            if (!aRes.passed) {
              throw new CommercePolicyRejectedError('Remaining item failed allergen check.', 'ALLERGEN_MATCH');
            }
          }
          existingCart.constraints = { ...effectiveConv };
          existingCart.updatedAt = new Date().toISOString();
        }
      }
      this.invalidateConfirmations(userId);
      return this.buildCartDto(userId);
    }

    const dietCheck = evaluateDishDiet(user.diet, dish.veg_type, dish.jain_friendly);
    if (!dietCheck.passed) {
      throw new CommercePolicyRejectedError(
        dietCheck.failureReason ?? 'Diet incompatible.',
        dietCheck.failureCode ?? 'DIET_INCOMPATIBLE'
      );
    }
    const allergenCheck = evaluateDishAllergens(allergenState, dish);
    if (!allergenCheck.passed) {
      throw new CommercePolicyRejectedError(
        allergenCheck.failureReason ?? 'Allergen incompatible.',
        allergenCheck.failureCode ?? 'ALLERGEN_MATCH'
      );
    }

    let targetCart: StoredCart;
    if (!existingCart) {
      targetCart = {
        cartId: crypto.randomUUID(),
        userId,
        restaurantId: restaurant.id,
        items: new Map(),
        constraints: { ...effectiveConv },
        updatedAt: new Date().toISOString(),
      };
      this.carts.set(userId, targetCart);
    } else if (existingCart.restaurantId !== restaurant.id) {
      if (!input.replaceCart) {
        throw new CommerceConflictError(
          `Cart already belongs to restaurant "${existingCart.restaurantId}". Pass replace_cart=true to replace.`,
          'CART_RESTAURANT_CONFLICT'
        );
      }
      existingCart.restaurantId = restaurant.id;
      existingCart.items.clear();
      existingCart.constraints = { ...effectiveConv };
      targetCart = existingCart;
    } else {
      targetCart = existingCart;
      for (const existingDishId of targetCart.items.keys()) {
        const existingDish = this.dishes.get(existingDishId)!;
        const dRes = evaluateDishDiet(user.diet, existingDish.veg_type, existingDish.jain_friendly);
        if (!dRes.passed) {
          throw new CommercePolicyRejectedError('Existing item failed diet check.', 'DIET_INCOMPATIBLE');
        }
        const aRes = evaluateDishAllergens(allergenState, existingDish);
        if (!aRes.passed) {
          throw new CommercePolicyRejectedError('Existing item failed allergen check.', 'ALLERGEN_MATCH');
        }
      }
    }

    const nextQty = mode === 'add' ? (targetCart.items.get(dishId) ?? 0) + input.quantity : input.quantity;
    if (nextQty < 1 || nextQty > 20) {
      throw new CommerceValidationError('Quantity must be between 1 and 20.', 'QUANTITY_OUT_OF_RANGE');
    }
    targetCart.items.set(dishId, nextQty);
    targetCart.constraints = { ...effectiveConv };
    targetCart.updatedAt = new Date().toISOString();
    this.invalidateConfirmations(userId);
    return this.buildCartDto(userId);
  }

  async removeCartItem(userId: string, dishId: string): Promise<CartDTO> {
    return this.mutateCartItem(userId, { dishId, quantity: 0, mode: 'set' });
  }

  async clearCart(userId: string): Promise<CartDTO> {
    this.carts.delete(userId);
    this.invalidateConfirmations(userId);
    return this.buildCartDto(userId);
  }

  async resetCartConstraints(userId: string, retainedAllergens?: string[]): Promise<CartDTO> {
    const cart = this.carts.get(userId);
    if (cart) {
      cart.constraints = {
        maxTotal: null,
        maxEtaMinutes: null,
        excludeAllergens: retainedAllergens ? [...retainedAllergens] : [],
      };
      cart.updatedAt = new Date().toISOString();
    }
    this.invalidateConfirmations(userId);
    return this.buildCartDto(userId);
  }

  async previewOrder(
    userId: string,
    rawPayload?: OrderPreviewRequestPayload | null
  ): Promise<OrderPreviewResponse> {
    const user = this.getPolicyUser(userId);
    const profile = this.authStore.profiles.get(userId)!;
    const cart = this.carts.get(userId);
    if (!cart || cart.items.size === 0) {
      throw new CommerceValidationError('Your cart is empty.', 'EMPTY_CART');
    }
    const restaurant = this.restaurants.get(cart.restaurantId)!;
    if (!restaurant.is_open) {
      throw new CommerceConflictError('Restaurant is closed.', 'RESTAURANT_CLOSED');
    }

    const explicitUserReset =
      (rawPayload?.reset_constraints ??
        rawPayload?.explicit_user_reset ??
        rawPayload?.explicitUserReset) === true;
    let suppliedConv;
    try {
      suppliedConv = normalizeConversationalConstraints({
        maxTotal: rawPayload?.max_total ?? rawPayload?.constraints?.maxTotal ?? null,
        maxEtaMinutes: rawPayload?.max_eta ?? rawPayload?.constraints?.maxEtaMinutes ?? null,
        excludeAllergens:
          rawPayload?.exclude_allergens ?? rawPayload?.constraints?.excludeAllergens ?? [],
      });
    } catch (error) {
      if (error instanceof PolicyValidationError) {
        throw new CommerceValidationError(error.message, error.code);
      }
      throw error;
    }

    const conv = mergeConversationalConstraints(cart.constraints, suppliedConv, {
      source: 'user',
      explicitUserReset,
    });

    const evalRes = evaluateCartPolicy({
      user,
      restaurant,
      items: Array.from(cart.items.entries()).map(([dishId, quantity]) => ({
        dish: this.dishes.get(dishId)!,
        quantity,
      })),
      conversation: conv,
    });

    if (!evalRes.eligible) {
      const f = evalRes.failures[0];
      throw new CommercePolicyRejectedError(f.message, f.code, { failures: evalRes.failures });
    }

    const allergenState = combineAllergenDeclarations(user.allergens, conv.excludeAllergens);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);
    const confirmationId = generateConfirmationId();

    const items: SafetyReceiptItem[] = Array.from(cart.items.entries())
      .map(([dishId, quantity]) => {
        const d = this.dishes.get(dishId)!;
        return {
          dishId: d.id,
          name: d.name,
          vegType: d.veg_type,
          jainFriendly: d.jain_friendly,
          allergens: Array.isArray(d.allergens) ? [...d.allergens] : [],
          unitPrice: d.price,
          quantity,
          lineTotal: d.price * quantity,
          prepMinutes: d.prep_minutes,
        };
      })
      .sort((a, b) => a.dishId.localeCompare(b.dishId));

    const acknowledgementReasons: string[] = [];
    if (evalRes.budget.requiresProfileBudgetAcknowledgement) {
      acknowledgementReasons.push(
        `Order total ₹${evalRes.totalAmount} exceeds your saved profile budget of ₹${evalRes.budget.profileBudget}.`
      );
    }
    if (evalRes.budget.requiresHighValueAcknowledgement) {
      acknowledgementReasons.push(
        `Order total ₹${evalRes.totalAmount} exceeds ₹2,000 and requires additional explicit confirmation.`
      );
    }

    const missingWarnings = Array.from(
      new Set(
        evalRes.itemResults.flatMap((r) =>
          r.allergens.missingAllergenMetadata ? r.allergens.limitations : []
        )
      )
    );

    const safetyReceipt = buildSafetyReceipt({
      generatedAt: now.toISOString(),
      userDiet: normalizeDietPreference(user.diet),
      allergenState,
      conversationalExcludeAllergens: conv.excludeAllergens ?? [],
      missingAllergenWarnings: missingWarnings,
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        isOpen: restaurant.is_open,
        openHours: restaurant.open_hours,
      },
      items,
      budget: evalRes.budget,
      acknowledgementReasons,
      eta: evalRes.eta,
      confirmationId,
      expiresAt: expiresAt.toISOString(),
    });

    const resolvedCoords =
      user.lat == null && user.lng == null
        ? getDefaultCoordinatesForCity(user.city)
        : validateCoordinates({ lat: user.lat, lng: user.lng }, 'User coordinates');

    const hash = computeCartSnapshotHash({
      userId,
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
      restaurantCity: restaurant.city,
      restaurantLat: restaurant.lat,
      restaurantLng: restaurant.lng,
      restaurantOpenHours: restaurant.open_hours,
      items: items.map((i) => ({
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
      subtotalAmount: evalRes.totalAmount,
      totalAmount: evalRes.totalAmount,
      estimatedEtaMinutes: evalRes.eta.estimatedMinutes,
      maxPrepMinutes: evalRes.eta.maxPrepMinutes,
      etaDistanceKm: evalRes.eta.distanceKm,
      deliveryAddress: profile.deliveryAddress,
      city: profile.city,
      userLat: resolvedCoords.lat,
      userLng: resolvedCoords.lng,
      diet: profile.diet,
      profileDefaultBudget: profile.defaultBudget ?? null,
      profileAllergens: [...profile.allergens],
      canonicalAllergens: allergenState.canonicalExcluded,
      conversationalExcludeAllergens: conv.excludeAllergens ?? [],
      conversationalMaxTotal: conv.maxTotal ?? null,
      conversationalMaxEta: conv.maxEtaMinutes ?? null,
      requiresAcknowledgement: evalRes.budget.requiresAdditionalAcknowledgement,
    });

    this.invalidateConfirmations(userId);
    this.confirmations.set(confirmationId, {
      id: confirmationId,
      userId,
      cartId: cart.cartId,
      restaurantId: restaurant.id,
      cartSnapshotHash: hash,
      subtotalAmount: evalRes.totalAmount,
      totalAmount: evalRes.totalAmount,
      estimatedEtaMinutes: evalRes.eta.estimatedMinutes,
      deliveryAddress: profile.deliveryAddress,
      requiresAcknowledgement: evalRes.budget.requiresAdditionalAcknowledgement,
      conversationalMaxTotal: conv.maxTotal ?? null,
      conversationalMaxEta: conv.maxEtaMinutes ?? null,
      conversationalExcludeAllergens: [...(conv.excludeAllergens ?? [])],
      safetyReceipt,
      expiresAt,
      consumedAt: null,
      invalidatedAt: null,
    });

    return {
      confirmation_id: confirmationId,
      expires_at: expiresAt.toISOString(),
      requires_acknowledgement: evalRes.budget.requiresAdditionalAcknowledgement,
      acknowledgement_reasons: acknowledgementReasons,
      subtotal: evalRes.totalAmount,
      total: evalRes.totalAmount,
      estimated_eta: evalRes.eta,
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        isOpen: restaurant.is_open,
        openHours: restaurant.open_hours,
      },
      delivery_address: profile.deliveryAddress,
      items,
      safety_receipt: safetyReceipt,
    };
  }

  async placeOrder(userId: string, rawPayload: PlaceOrderRequestPayload): Promise<OrderDTO> {
    if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
      throw new CommerceValidationError('Request body must be a JSON object.');
    }
    const confirmationId =
      typeof rawPayload.confirmation_id === 'string' ? rawPayload.confirmation_id.trim() : '';
    if (!confirmationId) {
      throw new CommerceValidationError('confirmation_id is required.', 'MISSING_CONFIRMATION_ID');
    }
    if (rawPayload.acknowledge !== undefined && typeof rawPayload.acknowledge !== 'boolean') {
      throw new CommerceValidationError('acknowledge must be a boolean.');
    }
    const acknowledge = rawPayload.acknowledge === true;
    const conf = this.confirmations.get(confirmationId);
    if (!conf) {
      throw new CommerceNotFoundError('Order confirmation not found.', 'CONFIRMATION_NOT_FOUND');
    }
    if (conf.userId !== userId) {
      throw new CommerceForbiddenError('Confirmation belongs to another user.', 'CONFIRMATION_USER_MISMATCH');
    }
    if (conf.consumedAt !== null) {
      throw new CommerceConflictError('Confirmation already used.', 'CONFIRMATION_ALREADY_USED');
    }
    if (conf.invalidatedAt !== null) {
      throw new CommerceConflictError('Confirmation invalidated after cart change.', 'CONFIRMATION_INVALIDATED');
    }
    const now = new Date();
    if (conf.expiresAt.getTime() <= now.getTime()) {
      throw new CommerceError(410, 'CONFIRMATION_EXPIRED', 'Order confirmation expired.');
    }

    const user = this.getPolicyUser(userId);
    const profile = this.authStore.profiles.get(userId)!;
    const cart = this.carts.get(userId);
    if (!cart || cart.items.size === 0 || cart.restaurantId !== conf.restaurantId) {
      throw new CommerceConflictError('Cart changed since preview.', 'CART_MODIFIED_SINCE_PREVIEW');
    }

    const restaurant = this.restaurants.get(cart.restaurantId)!;
    if (!restaurant.is_open) {
      throw new CommerceConflictError('Restaurant is now closed.', 'RESTAURANT_CLOSED');
    }

    const conv: ConversationalConstraints = {
      maxTotal: conf.conversationalMaxTotal,
      maxEtaMinutes: conf.conversationalMaxEta,
      excludeAllergens: conf.conversationalExcludeAllergens,
    };

    const evalRes = evaluateCartPolicy({
      user,
      restaurant,
      items: Array.from(cart.items.entries()).map(([dishId, quantity]) => ({
        dish: this.dishes.get(dishId)!,
        quantity,
      })),
      conversation: conv,
    });
    if (!evalRes.eligible) {
      const f = evalRes.failures[0];
      throw new CommercePolicyRejectedError(f.message, f.code, { failures: evalRes.failures });
    }

    const allergenState = combineAllergenDeclarations(user.allergens, conv.excludeAllergens);
    const items: SafetyReceiptItem[] = Array.from(cart.items.entries())
      .map(([dishId, quantity]) => {
        const d = this.dishes.get(dishId)!;
        return {
          dishId: d.id,
          name: d.name,
          vegType: d.veg_type,
          jainFriendly: d.jain_friendly,
          allergens: Array.isArray(d.allergens) ? [...d.allergens] : [],
          unitPrice: d.price,
          quantity,
          lineTotal: d.price * quantity,
          prepMinutes: d.prep_minutes,
        };
      })
      .sort((a, b) => a.dishId.localeCompare(b.dishId));

    const resolvedCoords =
      user.lat == null && user.lng == null
        ? getDefaultCoordinatesForCity(user.city)
        : validateCoordinates({ lat: user.lat, lng: user.lng }, 'User coordinates');

    const currentHash = computeCartSnapshotHash({
      userId,
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
      restaurantCity: restaurant.city,
      restaurantLat: restaurant.lat,
      restaurantLng: restaurant.lng,
      restaurantOpenHours: restaurant.open_hours,
      items: items.map((i) => ({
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
      subtotalAmount: evalRes.totalAmount,
      totalAmount: evalRes.totalAmount,
      estimatedEtaMinutes: evalRes.eta.estimatedMinutes,
      maxPrepMinutes: evalRes.eta.maxPrepMinutes,
      etaDistanceKm: evalRes.eta.distanceKm,
      deliveryAddress: profile.deliveryAddress,
      city: profile.city,
      userLat: resolvedCoords.lat,
      userLng: resolvedCoords.lng,
      diet: profile.diet,
      profileDefaultBudget: profile.defaultBudget ?? null,
      profileAllergens: [...profile.allergens],
      canonicalAllergens: allergenState.canonicalExcluded,
      conversationalExcludeAllergens: conv.excludeAllergens ?? [],
      conversationalMaxTotal: conv.maxTotal ?? null,
      conversationalMaxEta: conv.maxEtaMinutes ?? null,
      requiresAcknowledgement: evalRes.budget.requiresAdditionalAcknowledgement,
    });
    if (
      currentHash !== conf.cartSnapshotHash ||
      evalRes.totalAmount !== conf.totalAmount ||
      evalRes.eta.estimatedMinutes !== conf.estimatedEtaMinutes ||
      profile.deliveryAddress !== conf.deliveryAddress
    ) {
      throw new CommerceConflictError(
        'Cart, delivery details, ETA, or catalog pricing changed since preview. Request a new preview.',
        'CART_MODIFIED_SINCE_PREVIEW'
      );
    }

    const requiresAck = conf.requiresAcknowledgement || evalRes.budget.requiresAdditionalAcknowledgement;
    if (requiresAck && !acknowledge) {
      throw new CommerceConflictError('Explicit acknowledgement required.', 'ACKNOWLEDGEMENT_REQUIRED');
    }

    // Consume atomically synchronously before returning
    conf.consumedAt = now;
    const orderId = crypto.randomUUID();
    const historyEntry: OrderStatusHistoryDTO = {
      id: crypto.randomUUID(),
      status: 'PLACED',
      note: 'Order placed after preview verification and confirmation.',
      actor: 'user',
      changedAt: now.toISOString(),
    };

    const order: OrderDTO = {
      orderId,
      userId,
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
      confirmationId,
      status: 'PLACED',
      subtotal: evalRes.totalAmount,
      total: evalRes.totalAmount,
      estimatedEtaMinutes: evalRes.eta.estimatedMinutes,
      deliveryAddress: profile.deliveryAddress,
      city: profile.city,
      acknowledged: acknowledge,
      requiresAcknowledgement: requiresAck,
      safetyReceipt: conf.safetyReceipt,
      items,
      statusHistory: [historyEntry],
      placedAt: now.toISOString(),
      cancelledAt: null,
      updatedAt: now.toISOString(),
    };

    this.orders.set(orderId, order);
    this.carts.delete(userId);
    return order;
  }

  async listOrders(userId: string): Promise<OrderDTO[]> {
    return Array.from(this.orders.values())
      .filter((o) => o.userId === userId)
      .sort((a, b) => b.placedAt.localeCompare(a.placedAt));
  }

  async getOrder(userId: string, orderId: string): Promise<OrderDTO> {
    const order = this.orders.get(orderId);
    if (!order) {
      throw new CommerceNotFoundError('Order not found.', 'ORDER_NOT_FOUND');
    }
    if (order.userId !== userId) {
      throw new CommerceForbiddenError('Cannot access another user order.', 'ORDER_FORBIDDEN');
    }
    return order;
  }

  async cancelOrder(userId: string, orderId: string, note?: string): Promise<OrderDTO> {
    const order = await this.getOrder(userId, orderId);
    if (!canCancelOrderStatus(order.status)) {
      throw new CommerceConflictError(
        `Order in status "${order.status}" cannot be cancelled.`,
        'ORDER_NOT_CANCELLABLE'
      );
    }
    const now = new Date().toISOString();
    order.status = 'CANCELLED';
    order.cancelledAt = now;
    order.updatedAt = now;
    order.statusHistory.push({
      id: crypto.randomUUID(),
      status: 'CANCELLED',
      note: note?.trim() || 'Cancelled by authenticated user.',
      actor: 'user',
      changedAt: now,
    });
    return order;
  }

  async advanceOrderStatus(userId: string, orderId: string, note?: string): Promise<OrderDTO> {
    const order = await this.getOrder(userId, orderId);
    const prev = order.status;
    const next: OrderLifecycleStatus = getNextOrderLifecycleStatus(prev);
    const now = new Date().toISOString();
    order.status = next;
    order.updatedAt = now;
    order.statusHistory.push({
      id: crypto.randomUUID(),
      status: next,
      note: note?.trim() || `Transitioned from ${prev} to ${next}.`,
      actor: 'simulator',
      changedAt: now,
    });
    return order;
  }

  expireConfirmationForTest(confirmationId: string): void {
    const conf = this.confirmations.get(confirmationId);
    if (conf) {
      conf.expiresAt = new Date(Date.now() - 60_000);
    }
  }
}
