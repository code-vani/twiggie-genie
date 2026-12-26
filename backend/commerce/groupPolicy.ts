import type { SupportedDiet } from '../../shared/types/auth.ts';
import type {
  GroupCartItemViolationDTO,
  GroupMemberDTO,
  GroupSafetySummaryDTO,
} from '../../shared/types/groupOrder.ts';
import type {
  BudgetPolicyAssessment,
  NormalizedAllergenState,
  PolicyDishInput,
  PolicyRestaurantInput,
} from '../../shared/types/policy.ts';
import {
  evaluateBudgetPolicy,
  evaluateDishAllergens,
  evaluateDishDiet,
  evaluateEtaPolicy,
  getDefaultCoordinatesForCity,
  normalizeAllergenDeclaration,
  normalizeDietPreference,
  sanitizeRestaurantForLlm,
  validateCoordinates,
} from '../policy/index.ts';

const DIET_STRICTNESS_RANK: Record<SupportedDiet, number> = {
  nonveg: 1,
  eggetarian: 2,
  veg: 3,
  jain: 4,
};

export interface GroupMemberPolicyProfile {
  userId: string;
  name: string;
  role: 'owner' | 'participant';
  diet: SupportedDiet;
  allergens: string[];
  city: string;
  lat?: number;
  lng?: number;
  defaultBudget: number | null;
}

export interface GroupDishLineInput {
  itemId: string;
  dish: PolicyDishInput;
  quantity: number;
  addedByUserId: string;
  addedByName: string;
}

export interface EvaluatedGroupItem {
  itemId: string;
  eligible: boolean;
  violations: GroupCartItemViolationDTO[];
}

export interface GroupPolicyEvaluationResult {
  summary: GroupSafetySummaryDTO;
  allergenState: NormalizedAllergenState;
  itemEvaluations: Map<string, EvaluatedGroupItem>;
  budget: ReturnType<typeof evaluateBudgetPolicy>;
  eta: ReturnType<typeof evaluateEtaPolicy> | null;
}

export function resolveStrictestDiet(diets: SupportedDiet[]): SupportedDiet {
  if (diets.length === 0) return 'veg';
  let strictest: SupportedDiet = diets[0];
  for (const raw of diets) {
    const normalized = normalizeDietPreference(raw);
    if (DIET_STRICTNESS_RANK[normalized] > DIET_STRICTNESS_RANK[strictest]) {
      strictest = normalized;
    }
  }
  return strictest;
}

export function computeGroupAllergenUnion(members: GroupMemberPolicyProfile[]): NormalizedAllergenState {
  const combined: string[] = [];
  for (const member of members) {
    for (const allergen of member.allergens ?? []) {
      combined.push(allergen);
    }
  }
  return normalizeAllergenDeclaration(combined);
}

export function evaluateGroupDishEligibility(
  members: GroupMemberPolicyProfile[],
  restaurant: PolicyRestaurantInput,
  dish: PolicyDishInput,
  allergenState?: NormalizedAllergenState
): { eligible: boolean; violations: GroupCartItemViolationDTO[] } {
  const violations: GroupCartItemViolationDTO[] = [];
  const effectiveAllergens = allergenState ?? computeGroupAllergenUnion(members);

  if (restaurant.is_open !== true) {
    violations.push({
      stage: 'restaurant_open',
      code: 'RESTAURANT_CLOSED',
      message: `Restaurant "${restaurant.name}" (${restaurant.id}) is currently closed.`,
    });
  }

  // Enforce every participant's diet (strictest wins — nobody can bypass another member)
  const strictestDiet = resolveStrictestDiet(members.map((m) => m.diet));
  const dietResult = evaluateDishDiet(strictestDiet, dish.veg_type, dish.jain_friendly);
  if (!dietResult.passed) {
    const affectedNames = members
      .filter((m) => !evaluateDishDiet(m.diet, dish.veg_type, dish.jain_friendly).passed)
      .map((m) => m.name);
    violations.push({
      stage: 'diet',
      code: dietResult.failureCode ?? 'DIET_INCOMPATIBLE',
      message: `Blocked by group dietary policy (${strictestDiet}${
        affectedNames.length > 0 ? ` — ${affectedNames.join(', ')}` : ''
      }): ${dietResult.failureReason ?? 'Dish incompatible with participant diet.'}`,
    });
  }

  // Enforce the union of ALL participants' declared allergens
  const allergenResult = evaluateDishAllergens(effectiveAllergens, dish);
  if (!allergenResult.passed) {
    const matchedOwners =
      allergenResult.matchedAllergens.length > 0
        ? members
            .filter((m) => {
              const memberState = normalizeAllergenDeclaration(m.allergens ?? []);
              return allergenResult.matchedAllergens.some((tag) =>
                memberState.canonicalExcluded.includes(tag as never)
              );
            })
            .map((m) => m.name)
        : [];
    violations.push({
      stage: 'allergen',
      code: allergenResult.failureCode ?? 'ALLERGEN_MATCH',
      message:
        matchedOwners.length > 0
          ? `Blocked for group allergen safety (${matchedOwners.join(', ')}): ${allergenResult.failureReason}`
          : allergenResult.failureReason ?? 'Dish failed group allergen safety check.',
    });
  }

  return {
    eligible: violations.length === 0,
    violations,
  };
}

/**
 * Deterministically evaluates the entire group session (members, restaurant, and all items).
 * Never reads or trusts restaurant description prose for policy decisions.
 */
export function evaluateGroupOrderPolicy(input: {
  members: GroupMemberPolicyProfile[];
  restaurant: PolicyRestaurantInput;
  items: GroupDishLineInput[];
}): GroupPolicyEvaluationResult {
  const sanitizedRestaurant = sanitizeRestaurantForLlm(input.restaurant);
  const owner = input.members.find((m) => m.role === 'owner') ?? input.members[0];
  const strictestDiet = resolveStrictestDiet(input.members.map((m) => m.diet));
  const allergenState = computeGroupAllergenUnion(input.members);

  const distinctDiets = Array.from(new Set(input.members.map((m) => normalizeDietPreference(m.diet))));
  const dietaryConflicts: string[] = [];
  if (distinctDiets.length > 1) {
    dietaryConflicts.push(
      `Participants have mixed diets (${distinctDiets.join(', ')}). Applying the strictest group rule: "${strictestDiet}".`
    );
  }

  const participantCities = Array.from(new Set(input.members.map((m) => m.city.trim())));
  const cityMismatch = participantCities.some(
    (c) => c.toLowerCase() !== input.restaurant.city.trim().toLowerCase()
  );

  const memberBudgets = input.members
    .map((m) => m.defaultBudget)
    .filter((b): b is number => typeof b === 'number' && Number.isFinite(b) && b > 0);
  const minimumMemberBudget = memberBudgets.length > 0 ? Math.min(...memberBudgets) : null;
  const ownerBudget =
    owner && typeof owner.defaultBudget === 'number' && owner.defaultBudget > 0
      ? owner.defaultBudget
      : null;

  const itemEvaluations = new Map<string, EvaluatedGroupItem>();
  const unsafeItemMessages: string[] = [];
  const prepMinutesList: number[] = [];
  let totalAmount = 0;

  for (const line of input.items) {
    totalAmount += line.dish.price * line.quantity;
    prepMinutesList.push(line.dish.prep_minutes);

    const check = evaluateGroupDishEligibility(
      input.members,
      input.restaurant,
      line.dish,
      allergenState
    );
    itemEvaluations.set(line.itemId, {
      itemId: line.itemId,
      eligible: check.eligible,
      violations: check.violations,
    });
    if (!check.eligible) {
      for (const v of check.violations) {
        unsafeItemMessages.push(`${line.dish.name} (added by ${line.addedByName}): ${v.message}`);
      }
    }
  }

  const budget: BudgetPolicyAssessment =
    totalAmount > 0
      ? evaluateBudgetPolicy({
          totalAmount,
          profileBudget: ownerBudget,
          conversationalMaxTotal: null,
        })
      : {
          passed: true,
          totalAmount: 0,
          profileBudget: ownerBudget,
          conversationalMaxTotal: null,
          exceedsProfileBudget: false,
          requiresProfileBudgetAcknowledgement: false,
          exceedsHighValueThreshold: false,
          requiresHighValueAcknowledgement: false,
          exceedsConversationalMaxTotal: false,
          requiresAdditionalAcknowledgement: false,
          requiresExplicitConfirmation: true,
          failureCode: null,
          failureReason: null,
        };

  const exceedsMinimumMemberBudget =
    minimumMemberBudget !== null && totalAmount > minimumMemberBudget;

  let eta: ReturnType<typeof evaluateEtaPolicy> | null = null;
  if (prepMinutesList.length > 0 && owner) {
    const dest =
      typeof owner.lat === 'number' && typeof owner.lng === 'number'
        ? validateCoordinates({ lat: owner.lat, lng: owner.lng }, 'Owner coordinates')
        : getDefaultCoordinatesForCity(owner.city);
    const origin = validateCoordinates(
      { lat: input.restaurant.lat, lng: input.restaurant.lng },
      `Restaurant "${input.restaurant.id}" coordinates`
    );
    eta = evaluateEtaPolicy({
      prepMinutesList,
      origin,
      destination: dest,
      maxEtaMinutes: null,
    });
  }

  const acknowledgementReasons: string[] = [];
  if (budget.exceedsProfileBudget && ownerBudget !== null) {
    acknowledgementReasons.push(
      `Group total ₹${totalAmount} exceeds owner saved budget of ₹${ownerBudget}.`
    );
  }
  if (budget.exceedsHighValueThreshold) {
    acknowledgementReasons.push(
      `Group total ₹${totalAmount} exceeds the ₹2,000 high-value confirmation threshold.`
    );
  }

  const limitations = [...allergenState.limitations];
  if (cityMismatch) {
    limitations.push(
      `Participant cities (${participantCities.join(', ')}) differ from restaurant city (${input.restaurant.city}). Confirm delivery address with the group owner.`
    );
  }
  if (sanitizedRestaurant.hasSuspiciousContent) {
    limitations.push(
      'Restaurant description was flagged and quarantined as untrusted content; it was excluded from all policy decisions.'
    );
  }

  const requiresClarification =
    allergenState.requiresClarification || cityMismatch || dietaryConflicts.length > 0;

  return {
    summary: {
      strictestDiet,
      unionAllergens: allergenState.canonicalExcluded,
      unionRawAllergens: allergenState.rawDeclared,
      hasUnknownAllergens: allergenState.hasUnknownAllergens,
      unknownAllergens: allergenState.unknownAllergens,
      fishAllergyDeclared: allergenState.fishAllergyDeclared,
      dietaryConflicts,
      cityMismatch,
      participantCities,
      minimumMemberBudget,
      ownerBudget,
      totalAmount,
      exceedsOwnerBudget: budget.exceedsProfileBudget,
      exceedsHighValueThreshold: budget.exceedsHighValueThreshold,
      exceedsMinimumMemberBudget,
      requiresAcknowledgement: budget.requiresAdditionalAcknowledgement,
      acknowledgementReasons,
      hasUnsafeItems: unsafeItemMessages.length > 0,
      unsafeItemMessages,
      suspiciousRestaurantContent: sanitizedRestaurant.hasSuspiciousContent,
      restaurantOpen: input.restaurant.is_open === true,
      restaurantOpenHours: input.restaurant.open_hours,
      estimatedEtaMinutes: eta ? eta.estimatedMinutes : null,
      requiresClarification,
      limitations,
    },
    allergenState,
    itemEvaluations,
    budget,
    eta,
  };
}

export function buildGroupMemberDTO(member: GroupMemberPolicyProfile, joinedAt: string): GroupMemberDTO {
  return {
    userId: member.userId,
    name: member.name,
    role: member.role,
    diet: member.diet,
    allergens: [...member.allergens],
    city: member.city,
    defaultBudget: member.defaultBudget,
    joinedAt,
  };
}
