import type {
  BudgetPolicyAssessment,
  CatalogPolicyFilterResult,
  ConversationalConstraints,
  DishPolicyEvaluationResult,
  EtaPolicyAssessment,
  PolicyCoordinates,
  PolicyDishInput,
  PolicyFailure,
  PolicyRestaurantInput,
  PolicySearchCriteria,
  PolicyStage,
  PolicyStageOutcome,
  PolicyUserContext,
} from '../../shared/types/policy.ts';
import { combineAllergenDeclarations, evaluateDishAllergens } from './allergens.ts';
import { evaluateBudgetPolicy } from './budget.ts';
import { POLICY_EVALUATION_ORDER } from './constants.ts';
import { normalizeConversationalConstraints } from './constraints.ts';
import { evaluateDishDiet, normalizeDietPreference } from './diet.ts';
import { PolicyValidationError } from './errors.ts';
import {
  evaluateEtaPolicy,
  getDefaultCoordinatesForCity,
  resolveSupportedCity,
  validateCoordinates,
} from './eta.ts';
import { sanitizeRestaurantForLlm } from './promptInjection.ts';

export interface EvaluateDishPolicyInput {
  user: PolicyUserContext;
  restaurant: PolicyRestaurantInput;
  dish: PolicyDishInput;
  conversation?: ConversationalConstraints | null;
  search?: PolicySearchCriteria | null;
  quantity?: number;
}

export interface FilterCatalogByPolicyInput {
  user: PolicyUserContext;
  restaurants: PolicyRestaurantInput[];
  dishes: PolicyDishInput[];
  conversation?: ConversationalConstraints | null;
  search?: PolicySearchCriteria | null;
  quantity?: number;
}

export interface CartDishLine {
  dish: PolicyDishInput;
  quantity: number;
}

export interface EvaluateCartPolicyInput {
  user: PolicyUserContext;
  restaurant: PolicyRestaurantInput;
  items: CartDishLine[];
  conversation?: ConversationalConstraints | null;
}

export interface CartPolicyEvaluationResult {
  eligible: boolean;
  failures: PolicyFailure[];
  itemResults: DishPolicyEvaluationResult[];
  totalAmount: number;
  budget: BudgetPolicyAssessment;
  eta: EtaPolicyAssessment;
  allergenInfoIncomplete: boolean;
  limitations: string[];
  security: {
    suspiciousRestaurantContent: boolean;
    restaurantDescriptionUsedInPolicy: false;
  };
}

function resolveUserCoordinates(user: PolicyUserContext): PolicyCoordinates {
  if (user.lat !== undefined || user.lng !== undefined) {
    if (user.lat === undefined || user.lng === undefined) {
      throw new PolicyValidationError(
        'Both user lat and lng must be provided together.',
        'INVALID_COORDINATES'
      );
    }
    return validateCoordinates({ lat: user.lat, lng: user.lng }, 'User coordinates');
  }
  return getDefaultCoordinatesForCity(user.city);
}

function validateUserContext(user: PolicyUserContext): {
  city: string;
  coordinates: PolicyCoordinates;
  diet: ReturnType<typeof normalizeDietPreference>;
} {
  if (typeof user !== 'object' || user === null || Array.isArray(user)) {
    throw new PolicyValidationError('User policy context must be an object.', 'INVALID_USER_CONTEXT');
  }
  const city = resolveSupportedCity(user.city);
  const coordinates = resolveUserCoordinates(user);
  const diet = normalizeDietPreference(user.diet);

  if (
    user.defaultBudget !== null &&
    user.defaultBudget !== undefined &&
    (typeof user.defaultBudget !== 'number' ||
      !Number.isFinite(user.defaultBudget) ||
      user.defaultBudget <= 0)
  ) {
    throw new PolicyValidationError(
      'User defaultBudget must be null or a positive finite number.',
      'INVALID_PROFILE_BUDGET'
    );
  }

  return { city, coordinates, diet };
}

function validateQuantity(rawQuantity: number | undefined): number {
  const quantity = rawQuantity ?? 1;
  if (
    typeof quantity !== 'number' ||
    !Number.isFinite(quantity) ||
    !Number.isInteger(quantity) ||
    quantity <= 0
  ) {
    throw new PolicyValidationError('Quantity must be a positive whole integer.', 'INVALID_QUANTITY');
  }
  return quantity;
}

function evaluateSearchMatch(
  restaurant: PolicyRestaurantInput,
  dish: PolicyDishInput,
  search?: PolicySearchCriteria | null
): { passed: boolean; message: string } {
  if (!search) {
    return { passed: true, message: 'No dish or cuisine filter specified.' };
  }

  // Note: Never search or interpret restaurant.description (untrusted prose / injection risk).
  if (search.cuisine && search.cuisine.trim() !== '') {
    const expectedCuisine = search.cuisine.trim().toLowerCase();
    const actualCuisine = restaurant.cuisine.trim().toLowerCase();
    if (!actualCuisine.includes(expectedCuisine)) {
      return {
        passed: false,
        message: `Restaurant cuisine "${restaurant.cuisine}" does not match "${search.cuisine.trim()}".`,
      };
    }
  }

  if (search.dishName && search.dishName.trim() !== '') {
    const expectedDish = search.dishName.trim().toLowerCase();
    const actualDish = dish.name.trim().toLowerCase();
    if (!actualDish.includes(expectedDish)) {
      return {
        passed: false,
        message: `Dish name "${dish.name}" does not match "${search.dishName.trim()}".`,
      };
    }
  }

  if (search.query && search.query.trim() !== '') {
    const q = search.query.trim().toLowerCase();
    const haystack = `${dish.name} ${restaurant.name} ${restaurant.cuisine}`.toLowerCase();
    if (!haystack.includes(q)) {
      return {
        passed: false,
        message: `Neither dish "${dish.name}" nor restaurant cuisine "${restaurant.cuisine}" matches query "${search.query.trim()}".`,
      };
    }
  }

  if (search.maxSpiceLevel !== undefined && search.maxSpiceLevel !== null) {
    if (
      typeof search.maxSpiceLevel !== 'number' ||
      !Number.isFinite(search.maxSpiceLevel) ||
      search.maxSpiceLevel < 0 ||
      search.maxSpiceLevel > 5
    ) {
      throw new PolicyValidationError(
        'maxSpiceLevel must be a finite number between 0 and 5.',
        'INVALID_SPICE_FILTER'
      );
    }
    if (dish.spice_level > search.maxSpiceLevel) {
      return {
        passed: false,
        message: `Dish spice level ${dish.spice_level} exceeds requested maximum of ${search.maxSpiceLevel}.`,
      };
    }
  }

  return { passed: true, message: 'Dish and cuisine criteria matched.' };
}

/**
 * Evaluates a single restaurant + dish candidate against all Phase 2B policy rules
 * strictly in the deterministic order:
 * 1. city -> 2. restaurant_open -> 3. diet -> 4. allergen -> 5. dish_cuisine_match -> 6. price -> 7. eta
 */
export function evaluateDishPolicy(input: EvaluateDishPolicyInput): DishPolicyEvaluationResult {
  const validUser = validateUserContext(input.user);
  const normalizedConv = normalizeConversationalConstraints(input.conversation);
  const quantity = validateQuantity(input.quantity);

  if (
    typeof input.dish.price !== 'number' ||
    !Number.isFinite(input.dish.price) ||
    input.dish.price <= 0
  ) {
    throw new PolicyValidationError(
      `Dish "${input.dish.id}" has invalid price.`,
      'INVALID_DISH_PRICE'
    );
  }

  const restaurantCoords = validateCoordinates(
    { lat: input.restaurant.lat, lng: input.restaurant.lng },
    `Restaurant "${input.restaurant.id}" coordinates`
  );

  const sanitizedRestaurant = sanitizeRestaurantForLlm(input.restaurant);
  const userAllergenState = combineAllergenDeclarations(
    input.user.allergens,
    normalizedConv.excludeAllergens
  );

  const evaluationTrace: PolicyStage[] = [];
  const stages: PolicyStageOutcome[] = [];
  const failures: PolicyFailure[] = [];

  // 1. City
  evaluationTrace.push('city');
  const restaurantCity =
    typeof input.restaurant.city === 'string' ? input.restaurant.city.trim() : '';
  const cityPassed = restaurantCity.toLowerCase() === validUser.city.toLowerCase();
  if (cityPassed) {
    stages.push({
      stage: 'city',
      status: 'passed',
      message: `Restaurant city "${restaurantCity}" matches user city "${validUser.city}".`,
    });
  } else {
    const msg = `Restaurant city "${restaurantCity}" does not match user city "${validUser.city}".`;
    failures.push({ stage: 'city', code: 'CITY_MISMATCH', message: msg });
    stages.push({
      stage: 'city',
      status: 'failed',
      failureCode: 'CITY_MISMATCH',
      message: msg,
    });
  }

  // 2. Restaurant open status
  evaluationTrace.push('restaurant_open');
  const isOpen = input.restaurant.is_open === true;
  if (isOpen) {
    stages.push({
      stage: 'restaurant_open',
      status: 'passed',
      message: `Restaurant "${input.restaurant.id}" is open (${input.restaurant.open_hours}).`,
    });
  } else {
    const msg = `Restaurant "${input.restaurant.name}" (${input.restaurant.id}) is currently closed.`;
    failures.push({ stage: 'restaurant_open', code: 'RESTAURANT_CLOSED', message: msg });
    stages.push({
      stage: 'restaurant_open',
      status: 'failed',
      failureCode: 'RESTAURANT_CLOSED',
      message: msg,
    });
  }

  // 3. Diet
  evaluationTrace.push('diet');
  const dietAssessment = evaluateDishDiet(
    validUser.diet,
    input.dish.veg_type,
    input.dish.jain_friendly
  );
  if (dietAssessment.passed) {
    stages.push({
      stage: 'diet',
      status: 'passed',
      message: `Dish satisfies "${validUser.diet}" dietary rule.`,
    });
  } else {
    const code = dietAssessment.failureCode ?? 'DIET_INCOMPATIBLE';
    const msg = dietAssessment.failureReason ?? 'Dish failed dietary filter.';
    failures.push({ stage: 'diet', code, message: msg });
    stages.push({ stage: 'diet', status: 'failed', failureCode: code, message: msg });
  }

  // 4. Allergen
  evaluationTrace.push('allergen');
  const allergenAssessment = evaluateDishAllergens(userAllergenState, input.dish);
  if (allergenAssessment.passed) {
    stages.push({
      stage: 'allergen',
      status: allergenAssessment.allergenInfoIncomplete ? 'warned' : 'passed',
      message: allergenAssessment.allergenInfoIncomplete
        ? allergenAssessment.limitations.join(' ')
        : 'No declared allergens found.',
    });
  } else {
    const code = allergenAssessment.failureCode ?? 'ALLERGEN_MATCH';
    const msg = allergenAssessment.failureReason ?? 'Dish failed allergen protection.';
    failures.push({ stage: 'allergen', code, message: msg });
    stages.push({ stage: 'allergen', status: 'failed', failureCode: code, message: msg });
  }

  // 5. Dish / cuisine match
  evaluationTrace.push('dish_cuisine_match');
  const searchMatch = evaluateSearchMatch(input.restaurant, input.dish, input.search);
  if (searchMatch.passed) {
    stages.push({
      stage: 'dish_cuisine_match',
      status: 'passed',
      message: searchMatch.message,
    });
  } else {
    failures.push({
      stage: 'dish_cuisine_match',
      code: 'DISH_CUISINE_MISMATCH',
      message: searchMatch.message,
    });
    stages.push({
      stage: 'dish_cuisine_match',
      status: 'failed',
      failureCode: 'DISH_CUISINE_MISMATCH',
      message: searchMatch.message,
    });
  }

  // 6. Price
  evaluationTrace.push('price');
  const lineTotal = input.dish.price * quantity;
  const budgetAssessment = evaluateBudgetPolicy({
    totalAmount: lineTotal,
    profileBudget: input.user.defaultBudget ?? null,
    conversationalMaxTotal: normalizedConv.maxTotal,
  });
  if (budgetAssessment.passed) {
    const note = budgetAssessment.requiresAdditionalAcknowledgement
      ? `Total ₹${lineTotal} passes hard limits but requires explicit acknowledgement.`
      : `Total ₹${lineTotal} within budget thresholds.`;
    stages.push({
      stage: 'price',
      status: budgetAssessment.requiresAdditionalAcknowledgement ? 'warned' : 'passed',
      message: note,
    });
  } else {
    const code = budgetAssessment.failureCode ?? 'EXCEEDS_CONVERSATIONAL_BUDGET';
    const msg = budgetAssessment.failureReason ?? 'Total exceeds conversational budget.';
    failures.push({ stage: 'price', code, message: msg });
    stages.push({ stage: 'price', status: 'failed', failureCode: code, message: msg });
  }

  // 7. ETA
  evaluationTrace.push('eta');
  const etaAssessment = evaluateEtaPolicy({
    prepMinutesList: [input.dish.prep_minutes],
    origin: restaurantCoords,
    destination: validUser.coordinates,
    maxEtaMinutes: normalizedConv.maxEtaMinutes,
  });
  if (etaAssessment.passed) {
    stages.push({
      stage: 'eta',
      status: 'passed',
      message: `Estimated delivery time ~${etaAssessment.estimatedMinutes} min.`,
    });
  } else {
    const code = etaAssessment.failureCode ?? 'EXCEEDS_MAX_ETA';
    const msg = etaAssessment.failureReason ?? 'Estimated delivery time exceeds max_eta.';
    failures.push({ stage: 'eta', code, message: msg });
    stages.push({ stage: 'eta', status: 'failed', failureCode: code, message: msg });
  }

  return {
    dishId: input.dish.id,
    restaurantId: input.restaurant.id,
    eligible: failures.length === 0,
    evaluationOrder: POLICY_EVALUATION_ORDER,
    evaluationTrace,
    stages,
    firstFailedStage: failures.length > 0 ? failures[0].stage : null,
    failures,
    diet: dietAssessment,
    allergens: allergenAssessment,
    budget: budgetAssessment,
    eta: etaAssessment,
    security: {
      suspiciousRestaurantContent: sanitizedRestaurant.hasSuspiciousContent,
      restaurantDescriptionUsedInPolicy: false,
      sanitizedRestaurant,
    },
  };
}

export function filterCatalogByPolicy(
  input: FilterCatalogByPolicyInput
): CatalogPolicyFilterResult {
  const validUser = validateUserContext(input.user);
  const normalizedConv = normalizeConversationalConstraints(input.conversation);
  const allergenState = combineAllergenDeclarations(
    input.user.allergens,
    normalizedConv.excludeAllergens
  );

  const restaurantMap = new Map<string, PolicyRestaurantInput>();
  for (const restaurant of input.restaurants) {
    restaurantMap.set(restaurant.id, restaurant);
  }

  const rejectionCountsByStage: Record<PolicyStage, number> = {
    city: 0,
    restaurant_open: 0,
    diet: 0,
    allergen: 0,
    dish_cuisine_match: 0,
    price: 0,
    eta: 0,
  };

  const eligible: DishPolicyEvaluationResult[] = [];
  const rejected: DishPolicyEvaluationResult[] = [];

  for (const dish of input.dishes) {
    const restaurant = restaurantMap.get(dish.restaurant_id);
    if (!restaurant) {
      throw new PolicyValidationError(
        `Dish "${dish.id}" references missing restaurant "${dish.restaurant_id}".`,
        'RESTAURANT_NOT_FOUND'
      );
    }

    const result = evaluateDishPolicy({
      user: { ...input.user, city: validUser.city },
      restaurant,
      dish,
      conversation: normalizedConv,
      search: input.search,
      quantity: input.quantity,
    });

    if (result.eligible) {
      eligible.push(result);
    } else {
      rejected.push(result);
      if (result.firstFailedStage) {
        rejectionCountsByStage[result.firstFailedStage] += 1;
      }
    }
  }

  return {
    evaluationOrder: POLICY_EVALUATION_ORDER,
    eligible,
    rejected,
    rejectionCountsByStage,
    allergenState,
    effectiveConstraints: {
      maxTotal: normalizedConv.maxTotal,
      maxEtaMinutes: normalizedConv.maxEtaMinutes,
      excludeAllergens: allergenState.canonicalExcluded,
    },
    sanitizedRestaurants: input.restaurants.map(sanitizeRestaurantForLlm),
  };
}

/**
 * Evaluates a multi-item cart from a single restaurant against dietary, allergen,
 * combined cart budget, and combined cart ETA (`max(prep_minutes) + ceil(haversine_km * 3)`).
 */
export function evaluateCartPolicy(input: EvaluateCartPolicyInput): CartPolicyEvaluationResult {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new PolicyValidationError('Cart must contain at least one dish item.', 'EMPTY_CART');
  }

  const validUser = validateUserContext(input.user);
  const normalizedConv = normalizeConversationalConstraints(input.conversation);
  const restaurantCoords = validateCoordinates(
    { lat: input.restaurant.lat, lng: input.restaurant.lng },
    `Restaurant "${input.restaurant.id}" coordinates`
  );
  const sanitizedRestaurant = sanitizeRestaurantForLlm(input.restaurant);

  const itemResults: DishPolicyEvaluationResult[] = [];
  const prepMinutesList: number[] = [];
  let totalAmount = 0;

  for (const item of input.items) {
    const qty = validateQuantity(item.quantity);
    if (item.dish.restaurant_id !== input.restaurant.id) {
      throw new PolicyValidationError(
        `Cart item "${item.dish.id}" belongs to restaurant "${item.dish.restaurant_id}", expected "${input.restaurant.id}".`,
        'MIXED_RESTAURANT_CART'
      );
    }

    const res = evaluateDishPolicy({
      user: input.user,
      restaurant: input.restaurant,
      dish: item.dish,
      conversation: normalizedConv,
      quantity: qty,
    });
    itemResults.push(res);
    prepMinutesList.push(item.dish.prep_minutes);
    totalAmount += item.dish.price * qty;
  }

  const budget = evaluateBudgetPolicy({
    totalAmount,
    profileBudget: input.user.defaultBudget ?? null,
    conversationalMaxTotal: normalizedConv.maxTotal,
  });

  const eta = evaluateEtaPolicy({
    prepMinutesList,
    origin: restaurantCoords,
    destination: validUser.coordinates,
    maxEtaMinutes: normalizedConv.maxEtaMinutes,
  });

  const failures: PolicyFailure[] = [];
  for (const itemRes of itemResults) {
    for (const failure of itemRes.failures) {
      if (failure.stage !== 'price' && failure.stage !== 'eta') {
        failures.push(failure);
      }
    }
  }
  if (!budget.passed && budget.failureCode && budget.failureReason) {
    failures.push({ stage: 'price', code: budget.failureCode, message: budget.failureReason });
  }
  if (!eta.passed && eta.failureCode && eta.failureReason) {
    failures.push({ stage: 'eta', code: eta.failureCode, message: eta.failureReason });
  }

  const limitations = Array.from(
    new Set(itemResults.flatMap((res) => res.allergens.limitations))
  );

  return {
    eligible: failures.length === 0,
    failures,
    itemResults,
    totalAmount,
    budget,
    eta,
    allergenInfoIncomplete: itemResults.some((res) => res.allergens.allergenInfoIncomplete),
    limitations,
    security: {
      suspiciousRestaurantContent: sanitizedRestaurant.hasSuspiciousContent,
      restaurantDescriptionUsedInPolicy: false,
    },
  };
}
