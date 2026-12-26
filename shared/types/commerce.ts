import type { SupportedCity, SupportedDiet } from './auth.ts';
import type { ContextualDiscoverySignals } from './context.ts';
import type {
  ConversationalConstraints,
  DatasetAllergen,
  EtaEstimateResult,
  PolicyStage,
} from './policy.ts';

export type CartMutationMode = 'add' | 'set';

export type OrderLifecycleStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface DiscoveryQueryOptions {
  city?: string;
  cuisine?: string;
  query?: string;
  diet?: string;
  maxPrice?: number | null;
  minRating?: number | null;
  maxEta?: number | null;
  openOnly?: boolean;
  constraints?: ConversationalConstraints | null;
  contextualSignals?: ContextualDiscoverySignals | null;
}

export interface DiscoveredDishSummary {
  dishId: string;
  name: string;
  vegType: string;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  price: number;
  prepMinutes: number;
  rating: number;
  estimatedEtaMinutes: number;
  textRelevanceScore: number;
  compositeScore: number;
}

export interface DiscoveredRestaurantDTO {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  hasSuspiciousContent: boolean;
  descriptionSanitized: boolean;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  orderable: boolean;
  priceBand: number;
  estimatedEtaMinutes: number;
  etaDisclaimer: string;
  rankingScore: number;
  rankingBreakdown: {
    textRelevance: number;
    rating: number;
    eta: number;
    priceFit: number;
  };
  matchingDishCount: number;
  topMatchingDishes: DiscoveredDishSummary[];
}

export interface WhyNothingMatchedRelaxation {
  field: 'max_total' | 'max_price' | 'max_eta' | 'cuisine' | 'query' | 'min_rating';
  description: string;
  resultingMatchCount: number;
}

export interface NamedRestaurantMismatchDiagnostic {
  restaurantId: string;
  restaurantName: string;
  actualCity: string;
  requestedCity: string;
  isOpen: boolean;
  cuisine: string;
  openHours: string;
}

export interface WhyNothingMatchedReport {
  totalDishesEvaluated: number;
  matchedCount: number;
  evaluationOrder: readonly PolicyStage[];
  firstFailureCountsByStage: Record<PolicyStage, number>;
  firstFailurePercentagesByStage: Record<PolicyStage, number>;
  primaryBottleneckStage: PolicyStage | null;
  hardRestrictionsNeverRelaxed: readonly ['diet', 'allergens', 'restaurant_open'];
  suggestedRelaxations: WhyNothingMatchedRelaxation[];
  namedRestaurantMismatch?: NamedRestaurantMismatchDiagnostic | null;
  summary: string;
}

export interface RestaurantDiscoveryResponse {
  appliedFilters: {
    city: SupportedCity;
    diet: SupportedDiet;
    excludedAllergens: DatasetAllergen[];
    cuisine: string | null;
    query: string | null;
    maxPrice: number | null;
    minRating: number | null;
    maxEta: number | null;
    openOnly: boolean;
  };
  evaluationOrder: readonly PolicyStage[];
  allergenLimitations: string[];
  restaurants: DiscoveredRestaurantDTO[];
  totalRestaurantsMatched: number;
  whyNothingMatched: WhyNothingMatchedReport | null;
}

export interface MenuDishDTO {
  dishId: string;
  restaurantId: string;
  name: string;
  price: number;
  vegType: string;
  jainFriendly: boolean;
  allergens: string[] | null;
  spiceLevel: number;
  rating: number;
  prepMinutes: number;
  available: boolean;
  eligible: boolean;
  provenAllergenFree: boolean;
  allergenInfoIncomplete: boolean;
  limitations: string[];
  rejectionReasons: Array<{ stage: PolicyStage; code: string; message: string }>;
}

export interface RestaurantMenuResponse {
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    description: string;
    hasSuspiciousContent: boolean;
    lat: number;
    lng: number;
    rating: number;
    openHours: string;
    isOpen: boolean;
    orderable: boolean;
    priceBand: number;
  };
  appliedPolicy: {
    diet: SupportedDiet;
    excludedAllergens: DatasetAllergen[];
    allergenInfoIncomplete: boolean;
    limitations: string[];
  };
  items: MenuDishDTO[];
}

export interface CartItemDTO {
  dishId: string;
  name: string;
  vegType: string;
  jainFriendly: boolean;
  allergens: string[];
  unitPrice: number;
  quantity: number;
  lineTotal: number;
  prepMinutes: number;
  rating: number;
}

export interface CartDTO {
  cartId: string | null;
  userId: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    isOpen: boolean;
    openHours: string;
    lat: number;
    lng: number;
  } | null;
  items: CartItemDTO[];
  itemCount: number;
  subtotal: number;
  estimatedEta: EtaEstimateResult | null;
  constraints: {
    maxTotal: number | null;
    maxEtaMinutes: number | null;
    excludeAllergens: string[];
  };
  updatedAt: string | null;
}

export interface AddToCartRequestPayload {
  dish_id?: string;
  dishId?: string;
  quantity: number;
  mode?: CartMutationMode;
  replace_cart?: boolean;
  replaceCart?: boolean;
  max_total?: number | null;
  max_eta?: number | null;
  exclude_allergens?: string[];
  reset_constraints?: boolean;
  explicit_user_reset?: boolean;
  explicitUserReset?: boolean;
  constraints?: ConversationalConstraints;
}

export interface UpdateCartItemRequestPayload {
  quantity: number;
  mode?: CartMutationMode;
  replace_cart?: boolean;
  replaceCart?: boolean;
  max_total?: number | null;
  max_eta?: number | null;
  exclude_allergens?: string[];
  reset_constraints?: boolean;
  explicit_user_reset?: boolean;
  explicitUserReset?: boolean;
  constraints?: ConversationalConstraints;
}

export interface SafetyReceiptItem {
  dishId: string;
  name: string;
  vegType: string;
  jainFriendly: boolean;
  allergens: string[];
  unitPrice: number;
  quantity: number;
  lineTotal: number;
  prepMinutes: number;
}

export interface SafetyReceipt {
  generatedAt: string;
  dietChecked: {
    userDiet: SupportedDiet;
    allItemsCompliant: boolean;
  };
  allergensExcluded: {
    declaredRaw: string[];
    canonicalExcluded: DatasetAllergen[];
    conversationalExcluded: string[];
  };
  missingAllergenWarnings: string[];
  fishLimitation: {
    applicable: boolean;
    guaranteedSafe: boolean;
    warning: string | null;
  };
  restaurantStatus: {
    restaurantId: string;
    restaurantName: string;
    isOpen: boolean;
    openHours: string;
    verifiedAt: string;
  };
  items: SafetyReceiptItem[];
  pricing: {
    subtotal: number;
    total: number;
    profileBudget: number | null;
    conversationalMaxTotal: number | null;
    exceedsProfileBudget: boolean;
    exceedsHighValueThreshold: boolean;
    requiresAcknowledgement: boolean;
    acknowledgementReasons: string[];
  };
  eta: EtaEstimateResult;
  confirmation: {
    confirmationId: string;
    expiresAt: string;
  };
}

export interface OrderPreviewRequestPayload {
  max_total?: number | null;
  max_eta?: number | null;
  exclude_allergens?: string[];
  reset_constraints?: boolean;
  explicit_user_reset?: boolean;
  explicitUserReset?: boolean;
  constraints?: ConversationalConstraints;
  strict_diet?: string | null;
  strictDiet?: string | null;
}

export interface OrderPreviewResponse {
  confirmation_id: string;
  expires_at: string;
  requires_acknowledgement: boolean;
  acknowledgement_reasons: string[];
  subtotal: number;
  total: number;
  estimated_eta: EtaEstimateResult;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    isOpen: boolean;
    openHours: string;
  };
  delivery_address: string;
  items: SafetyReceiptItem[];
  safety_receipt: SafetyReceipt;
}

export interface PlaceOrderRequestPayload {
  confirmation_id: string;
  acknowledge?: boolean;
}

export interface OrderStatusHistoryDTO {
  id: string;
  status: OrderLifecycleStatus;
  note: string;
  actor: string;
  changedAt: string;
}

export interface OrderDTO {
  orderId: string;
  userId: string;
  restaurantId: string;
  restaurantName: string;
  confirmationId: string;
  status: OrderLifecycleStatus;
  subtotal: number;
  total: number;
  estimatedEtaMinutes: number;
  deliveryAddress: string;
  city: string;
  acknowledged: boolean;
  requiresAcknowledgement: boolean;
  safetyReceipt: SafetyReceipt;
  items: SafetyReceiptItem[];
  statusHistory: OrderStatusHistoryDTO[];
  placedAt: string;
  cancelledAt: string | null;
  updatedAt: string;
}
