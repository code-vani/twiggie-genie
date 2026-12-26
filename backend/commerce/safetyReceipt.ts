import type { SupportedDiet } from '../../shared/types/auth.ts';
import type {
  SafetyReceipt,
  SafetyReceiptItem,
} from '../../shared/types/commerce.ts';
import type {
  BudgetPolicyAssessment,
  EtaEstimateResult,
  NormalizedAllergenState,
} from '../../shared/types/policy.ts';

export interface BuildSafetyReceiptInput {
  generatedAt: string;
  userDiet: SupportedDiet;
  allergenState: NormalizedAllergenState;
  conversationalExcludeAllergens: string[];
  missingAllergenWarnings: string[];
  restaurant: {
    id: string;
    name: string;
    isOpen: boolean;
    openHours: string;
  };
  items: SafetyReceiptItem[];
  budget: BudgetPolicyAssessment;
  acknowledgementReasons: string[];
  eta: EtaEstimateResult;
  confirmationId: string;
  expiresAt: string;
}

/**
 * Deterministically builds the Safety Receipt from verified backend policy and
 * PostgreSQL pricing/availability state. Never constructed from LLM output.
 */
export function buildSafetyReceipt(input: BuildSafetyReceiptInput): SafetyReceipt {
  return {
    generatedAt: input.generatedAt,
    dietChecked: {
      userDiet: input.userDiet,
      allItemsCompliant: true,
    },
    allergensExcluded: {
      declaredRaw: [...input.allergenState.rawDeclared],
      canonicalExcluded: [...input.allergenState.canonicalExcluded],
      conversationalExcluded: [...input.conversationalExcludeAllergens],
    },
    missingAllergenWarnings: [...input.missingAllergenWarnings],
    fishLimitation: {
      applicable: input.allergenState.fishAllergyDeclared,
      guaranteedSafe: !input.allergenState.fishAllergyDeclared,
      warning: input.allergenState.fishAllergyDeclared
        ? 'Fish allergy is not tagged structurally in catalog metadata; name-based detection is incomplete and fish safety cannot be guaranteed.'
        : null,
    },
    restaurantStatus: {
      restaurantId: input.restaurant.id,
      restaurantName: input.restaurant.name,
      isOpen: input.restaurant.isOpen,
      openHours: input.restaurant.openHours,
      verifiedAt: input.generatedAt,
    },
    items: input.items.map((item) => ({
      ...item,
      allergens: [...item.allergens],
    })),
    pricing: {
      subtotal: input.budget.totalAmount,
      total: input.budget.totalAmount,
      profileBudget: input.budget.profileBudget,
      conversationalMaxTotal: input.budget.conversationalMaxTotal,
      exceedsProfileBudget: input.budget.exceedsProfileBudget,
      exceedsHighValueThreshold: input.budget.exceedsHighValueThreshold,
      requiresAcknowledgement: input.budget.requiresAdditionalAcknowledgement,
      acknowledgementReasons: [...input.acknowledgementReasons],
    },
    eta: { ...input.eta },
    confirmation: {
      confirmationId: input.confirmationId,
      expiresAt: input.expiresAt,
    },
  };
}
