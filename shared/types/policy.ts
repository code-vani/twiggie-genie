import type { SupportedCity, SupportedDiet } from './auth.ts';

export type DatasetAllergen =
  | 'dairy'
  | 'gluten'
  | 'soy'
  | 'peanut'
  | 'tree_nut'
  | 'egg'
  | 'shellfish';

export type PolicyStage =
  | 'city'
  | 'restaurant_open'
  | 'diet'
  | 'allergen'
  | 'dish_cuisine_match'
  | 'price'
  | 'eta';

export type PolicyFailureCode =
  | 'CITY_MISMATCH'
  | 'RESTAURANT_CLOSED'
  | 'DIET_INCOMPATIBLE'
  | 'INVALID_DISH_DIET_METADATA'
  | 'ALLERGEN_MATCH'
  | 'UNKNOWN_ALLERGEN_SAFE_BLOCK'
  | 'MISSING_ALLERGEN_METADATA'
  | 'FISH_NAME_MATCH'
  | 'DISH_CUISINE_MISMATCH'
  | 'EXCEEDS_CONVERSATIONAL_BUDGET'
  | 'EXCEEDS_MAX_ETA'
  | 'RESTAURANT_NOT_FOUND';

export interface PolicyCoordinates {
  lat: number;
  lng: number;
}

export interface PolicyUserContext {
  userId?: string;
  city: SupportedCity | string;
  lat?: number;
  lng?: number;
  diet: SupportedDiet | string;
  allergens: string[];
  defaultBudget: number | null;
}

export interface ConversationalConstraints {
  maxTotal?: number | null;
  maxEtaMinutes?: number | null;
  excludeAllergens?: string[];
}

export interface PolicySearchCriteria {
  query?: string;
  cuisine?: string;
  dishName?: string;
  maxSpiceLevel?: number | null;
}

export interface PolicyRestaurantInput {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description?: string | null;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  hasSuspiciousContent?: boolean;
}

export interface PolicyDishInput {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens?: string[] | null;
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface NormalizedAllergenState {
  rawDeclared: string[];
  canonicalExcluded: DatasetAllergen[];
  aliasMappings: Record<string, DatasetAllergen[]>;
  unknownAllergens: string[];
  hasUnknownAllergens: boolean;
  fishAllergyDeclared: boolean;
  allergenDetectionIncomplete: boolean;
  requiresClarification: boolean;
  safeBlock: boolean;
  limitations: string[];
}

export interface DishAllergenAssessment {
  passed: boolean;
  provenAllergenFree: boolean;
  allergenInfoIncomplete: boolean;
  missingAllergenMetadata: boolean;
  matchedAllergens: DatasetAllergen[];
  unknownAllergens: string[];
  fishAllergyDeclared: boolean;
  fishNameDetected: boolean;
  fishSafetyGuaranteed: boolean;
  requiresClarification: boolean;
  limitations: string[];
  failureCode: PolicyFailureCode | null;
  failureReason: string | null;
}

export interface DietAssessment {
  passed: boolean;
  userDiet: SupportedDiet;
  dishVegType: string;
  jainFriendly: boolean;
  failureCode: PolicyFailureCode | null;
  failureReason: string | null;
}

export interface BudgetPolicyAssessment {
  passed: boolean;
  totalAmount: number;
  profileBudget: number | null;
  conversationalMaxTotal: number | null;
  exceedsProfileBudget: boolean;
  requiresProfileBudgetAcknowledgement: boolean;
  exceedsHighValueThreshold: boolean;
  requiresHighValueAcknowledgement: boolean;
  exceedsConversationalMaxTotal: boolean;
  requiresAdditionalAcknowledgement: boolean;
  requiresExplicitConfirmation: boolean;
  failureCode: PolicyFailureCode | null;
  failureReason: string | null;
}

export interface EtaEstimateResult {
  estimatedMinutes: number;
  maxPrepMinutes: number;
  travelMinutes: number;
  distanceKm: number;
  isEstimate: true;
  disclaimer: string;
}

export interface EtaPolicyAssessment extends EtaEstimateResult {
  passed: boolean;
  maxEtaMinutes: number | null;
  exceedsMaxEta: boolean;
  failureCode: PolicyFailureCode | null;
  failureReason: string | null;
}

export interface PolicyFailure {
  stage: PolicyStage;
  code: PolicyFailureCode;
  message: string;
}

export interface PolicyStageOutcome {
  stage: PolicyStage;
  status: 'passed' | 'failed' | 'warned';
  failureCode?: PolicyFailureCode;
  message: string;
}

export interface SanitizedRestaurantContext {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  hasSuspiciousContent: boolean;
  matchedInjectionRules: string[];
  descriptionIncluded: false;
  descriptionQuarantineReason: string;
}

export interface DishPolicyEvaluationResult {
  dishId: string;
  restaurantId: string;
  eligible: boolean;
  evaluationOrder: readonly PolicyStage[];
  evaluationTrace: PolicyStage[];
  stages: PolicyStageOutcome[];
  firstFailedStage: PolicyStage | null;
  failures: PolicyFailure[];
  diet: DietAssessment;
  allergens: DishAllergenAssessment;
  budget: BudgetPolicyAssessment;
  eta: EtaPolicyAssessment;
  security: {
    suspiciousRestaurantContent: boolean;
    restaurantDescriptionUsedInPolicy: false;
    sanitizedRestaurant: SanitizedRestaurantContext;
  };
}

export interface CatalogPolicyFilterResult {
  evaluationOrder: readonly PolicyStage[];
  eligible: DishPolicyEvaluationResult[];
  rejected: DishPolicyEvaluationResult[];
  rejectionCountsByStage: Record<PolicyStage, number>;
  allergenState: NormalizedAllergenState;
  effectiveConstraints: {
    maxTotal: number | null;
    maxEtaMinutes: number | null;
    excludeAllergens: DatasetAllergen[];
  };
  sanitizedRestaurants: SanitizedRestaurantContext[];
}
