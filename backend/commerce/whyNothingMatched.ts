import * as fuzzball from 'fuzzball';
import type {
  NamedRestaurantMismatchDiagnostic,
  WhyNothingMatchedRelaxation,
  WhyNothingMatchedReport,
} from '../../shared/types/commerce.ts';
import type {
  ConversationalConstraints,
  PolicyDishInput,
  PolicyRestaurantInput,
  PolicySearchCriteria,
  PolicyStage,
  PolicyUserContext,
} from '../../shared/types/policy.ts';
import {
  combineAllergenDeclarations,
  evaluateBudgetPolicy,
  evaluateDishAllergens,
  evaluateDishDiet,
  evaluateEtaPolicy,
  getDefaultCoordinatesForCity,
  normalizeConversationalConstraints,
  normalizeDietPreference,
  POLICY_EVALUATION_ORDER,
  resolveSupportedCity,
  validateCoordinates,
} from '../policy/index.ts';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractStandaloneNumbers(text: string): string[] {
  return text.match(/\b\d+\b/g) ?? [];
}

function hasIncompatibleRestaurantNumber(query: string, restaurantName: string): boolean {
  const qNums = extractStandaloneNumbers(query);
  if (qNums.length === 0) return false;
  const rNums = extractStandaloneNumbers(restaurantName);
  if (rNums.length === 0) return false;
  return qNums.join(',') !== rNums.join(',');
}

/**
 * Computes fuzzy text relevance [0..1] against structured dish/restaurant metadata ONLY.
 * Never reads `restaurant.description` (untrusted / injection-quarantined prose).
 */
export function scoreFuzzyCatalogMatch(
  query: string,
  restaurant: Pick<PolicyRestaurantInput, 'name' | 'cuisine'>,
  dish: Pick<PolicyDishInput, 'name'>
): { matched: boolean; score: number } {
  const q = query.trim().toLowerCase();
  if (q === '') {
    return { matched: true, score: 1 };
  }

  const numberedRestaurantMismatch = hasIncompatibleRestaurantNumber(q, restaurant.name);
  const targets: Array<{ text: string; isRestaurantName: boolean }> = [
    { text: dish.name, isRestaurantName: false },
    { text: restaurant.cuisine, isRestaurantName: false },
    { text: restaurant.name, isRestaurantName: true },
  ];
  const wordRegex = new RegExp(`\\b${escapeRegExp(q)}\\b`, 'i');
  let best = 0;

  for (const entry of targets) {
    const target = entry.text.trim().toLowerCase();
    if (!target) continue;

    // Prevent numbered catalog restaurants like "Dosa Co 25" from falsely matching "Dosa Co 87".
    if (entry.isRestaurantName && numberedRestaurantMismatch) {
      continue;
    }

    if (target === q) {
      return { matched: true, score: 1 };
    }
    if (wordRegex.test(target) || (q.length >= 4 && target.includes(q))) {
      best = Math.max(best, 0.96);
      continue;
    }

    const tokenSet = fuzzball.token_set_ratio(q, target);
    const tokenSort = fuzzball.token_sort_ratio(q, target);
    const partial = q.length >= 5 ? fuzzball.partial_token_set_ratio(q, target) : 0;
    const wratio = q.length >= 5 ? fuzzball.WRatio(q, target) : 0;
    const fuzzyMax = Math.max(tokenSet, tokenSort, partial, wratio) / 100;
    if (fuzzyMax > best) {
      best = fuzzyMax;
    }
  }

  return {
    matched: best >= 0.72,
    score: Math.round(best * 1000) / 1000,
  };
}

export function evaluateDiscoverySearchStage(
  restaurant: PolicyRestaurantInput,
  dish: PolicyDishInput,
  search?: PolicySearchCriteria | null
): { passed: boolean; textRelevance: number } {
  if (!search) {
    return { passed: true, textRelevance: 1 };
  }

  let textRelevance = 1;

  if (search.cuisine && search.cuisine.trim() !== '') {
    const cuisineQ = search.cuisine.trim().toLowerCase();
    const restCuisine = restaurant.cuisine.trim().toLowerCase();
    const fuzzyCuisine = Math.max(
      fuzzball.token_set_ratio(cuisineQ, restCuisine),
      cuisineQ.length >= 5 ? fuzzball.WRatio(cuisineQ, restCuisine) : 0
    );
    if (!restCuisine.includes(cuisineQ) && fuzzyCuisine < 78) {
      return { passed: false, textRelevance: fuzzyCuisine / 100 };
    }
    textRelevance = restCuisine.includes(cuisineQ) ? 1 : fuzzyCuisine / 100;
  }

  const textQuery = search.query?.trim() || search.dishName?.trim() || '';
  if (textQuery !== '') {
    const fuzzy = scoreFuzzyCatalogMatch(textQuery, restaurant, dish);
    if (!fuzzy.matched) {
      return { passed: false, textRelevance: fuzzy.score };
    }
    textRelevance = search.cuisine ? Math.min(textRelevance, fuzzy.score) : fuzzy.score;
  }

  if (
    search.maxSpiceLevel !== undefined &&
    search.maxSpiceLevel !== null &&
    dish.spice_level > search.maxSpiceLevel
  ) {
    return { passed: false, textRelevance };
  }

  return { passed: true, textRelevance };
}

export interface WhyNothingMatchedInput {
  user: PolicyUserContext;
  restaurants: PolicyRestaurantInput[];
  dishes: PolicyDishInput[];
  conversation?: ConversationalConstraints | null;
  search?: PolicySearchCriteria | null;
  maxPrice?: number | null;
  minRating?: number | null;
}

interface InternalCountRun {
  matchedCount: number;
  firstFailureCountsByStage: Record<PolicyStage, number>;
}

function runOrderedCountingPass(
  input: WhyNothingMatchedInput
): InternalCountRun {
  const validCity = resolveSupportedCity(input.user.city);
  const validDiet = normalizeDietPreference(input.user.diet);
  const userCoords =
    input.user.lat !== undefined && input.user.lng !== undefined
      ? validateCoordinates({ lat: input.user.lat, lng: input.user.lng }, 'User coordinates')
      : getDefaultCoordinatesForCity(validCity);

  const conv = normalizeConversationalConstraints(input.conversation);
  const allergenState = combineAllergenDeclarations(
    input.user.allergens,
    conv.excludeAllergens
  );

  const effectiveMaxPrice =
    input.maxPrice !== undefined && input.maxPrice !== null && conv.maxTotal !== null
      ? Math.min(input.maxPrice, conv.maxTotal)
      : input.maxPrice ?? conv.maxTotal;

  const restaurantMap = new Map<string, PolicyRestaurantInput>();
  for (const r of input.restaurants) {
    restaurantMap.set(r.id, r);
  }

  const firstFailureCountsByStage: Record<PolicyStage, number> = {
    city: 0,
    restaurant_open: 0,
    diet: 0,
    allergen: 0,
    dish_cuisine_match: 0,
    price: 0,
    eta: 0,
  };

  let matchedCount = 0;

  for (const dish of input.dishes) {
    const restaurant = restaurantMap.get(dish.restaurant_id);
    if (!restaurant) {
      continue;
    }

    // 1. City
    if (restaurant.city.trim().toLowerCase() !== validCity.toLowerCase()) {
      firstFailureCountsByStage.city += 1;
      continue;
    }

    // 2. Restaurant open status
    if (restaurant.is_open !== true) {
      firstFailureCountsByStage.restaurant_open += 1;
      continue;
    }

    // 3. Diet
    const dietRes = evaluateDishDiet(validDiet, dish.veg_type, dish.jain_friendly);
    if (!dietRes.passed) {
      firstFailureCountsByStage.diet += 1;
      continue;
    }

    // 4. Allergen
    const allergenRes = evaluateDishAllergens(allergenState, dish);
    if (!allergenRes.passed) {
      firstFailureCountsByStage.allergen += 1;
      continue;
    }

    // 5. Dish / cuisine match (and optional restaurant minimum rating if supplied)
    const searchRes = evaluateDiscoverySearchStage(restaurant, dish, input.search);
    if (
      !searchRes.passed ||
      (input.minRating !== undefined &&
        input.minRating !== null &&
        restaurant.rating < input.minRating)
    ) {
      firstFailureCountsByStage.dish_cuisine_match += 1;
      continue;
    }

    // 6. Price
    if (effectiveMaxPrice !== null) {
      const budgetRes = evaluateBudgetPolicy({
        totalAmount: dish.price,
        profileBudget: input.user.defaultBudget,
        conversationalMaxTotal: effectiveMaxPrice,
      });
      if (!budgetRes.passed) {
        firstFailureCountsByStage.price += 1;
        continue;
      }
    }

    // 7. ETA
    if (conv.maxEtaMinutes !== null) {
      const etaRes = evaluateEtaPolicy({
        prepMinutesList: [dish.prep_minutes],
        origin: { lat: restaurant.lat, lng: restaurant.lng },
        destination: userCoords,
        maxEtaMinutes: conv.maxEtaMinutes,
      });
      if (!etaRes.passed) {
        firstFailureCountsByStage.eta += 1;
        continue;
      }
    }

    matchedCount += 1;
  }

  return {
    matchedCount,
    firstFailureCountsByStage,
  };
}

export function findNamedRestaurantDiagnostic(
  restaurants: PolicyRestaurantInput[],
  query: string | undefined | null,
  requestedCity: string
): NamedRestaurantMismatchDiagnostic | null {
  const rawQuery = query?.trim();
  if (!rawQuery || rawQuery.length < 3) {
    return null;
  }

  const qLower = rawQuery.toLowerCase();
  const qNumbers = extractStandaloneNumbers(qLower);

  let bestRestaurant: PolicyRestaurantInput | null = null;
  let bestScore = 0;

  for (const r of restaurants) {
    const rNameLower = r.name.trim().toLowerCase();
    if (!rNameLower) continue;

    if (rNameLower === qLower) {
      return {
        restaurantId: r.id,
        restaurantName: r.name,
        actualCity: r.city,
        requestedCity,
        isOpen: r.is_open === true,
        cuisine: r.cuisine,
        openHours: r.open_hours,
      };
    }

    if (hasIncompatibleRestaurantNumber(qLower, r.name)) {
      continue;
    }

    // If catalog restaurant is numbered (e.g. "Dosa Co 25") and user didn't give a number,
    // avoid falsely claiming a generic query like "Dosa Co" uniquely refers to a single branch.
    const rNumbers = extractStandaloneNumbers(rNameLower);
    if (rNumbers.length > 0 && qNumbers.length === 0) {
      continue;
    }

    const tokenSort = fuzzball.token_sort_ratio(qLower, rNameLower);
    const wratio = rawQuery.length >= 5 ? fuzzball.WRatio(qLower, rNameLower) : 0;
    const score = Math.max(tokenSort, wratio) / 100;

    if (score >= 0.86) {
      const sameCityBonus =
        r.city.trim().toLowerCase() === requestedCity.trim().toLowerCase() ? 0.01 : 0;
      if (score + sameCityBonus > bestScore) {
        bestScore = score + sameCityBonus;
        bestRestaurant = r;
      }
    }
  }

  if (!bestRestaurant) {
    return null;
  }

  return {
    restaurantId: bestRestaurant.id,
    restaurantName: bestRestaurant.name,
    actualCity: bestRestaurant.city,
    requestedCity,
    isOpen: bestRestaurant.is_open === true,
    cuisine: bestRestaurant.cuisine,
    openHours: bestRestaurant.open_hours,
  };
}

function describeBottleneckNaturally(params: {
  stage: PolicyStage | null;
  city: string;
  diet: string;
  cuisine?: string | null;
  query?: string | null;
  maxEtaMinutes: number | null;
  maxPrice: number | null;
}): string {
  const { stage, city, diet, cuisine, query, maxEtaMinutes, maxPrice } = params;
  switch (stage) {
    case 'city':
      return `No matching restaurants are currently available in ${city}.`;
    case 'restaurant_open':
      return `Matching restaurants in ${city} are currently closed.`;
    case 'diet':
      return `No dishes met your ${diet} dietary requirement${cuisine ? ` for ${cuisine}` : ''}.`;
    case 'allergen':
      return `All candidate dishes were filtered out by your allergen exclusions${query ? ` for "${query}"` : ''}.`;
    case 'dish_cuisine_match':
      return `No open policy-compliant restaurants in ${city} matched ${
        cuisine ? `${cuisine} cuisine` : ''
      }${cuisine && query ? ' and ' : ''}${query ? `"${query}"` : !cuisine ? 'your search criteria' : ''}.`;
    case 'price':
      return `No safe dishes fit within your ${maxPrice !== null ? `₹${maxPrice} ` : ''}budget filter.`;
    case 'eta':
      return `No safe dishes could be delivered within your ${
        maxEtaMinutes !== null ? `${maxEtaMinutes}-minute ` : ''
      }delivery time limit.`;
    default:
      return 'No dishes matched all active filters and safety protections.';
  }
}

/**
 * Reusable Why Nothing Matched explanation engine:
 * - Counts each dish ONCE under the FIRST filter it fails in strict 1..7 order.
 * - Tests safe alternative relaxations (never relaxing diet, allergens, or open status).
 * - Only recommends a relaxation if re-evaluation produces > 0 matching dishes.
 */
export function explainWhyNothingMatched(
  input: WhyNothingMatchedInput
): WhyNothingMatchedReport {
  const validCity = resolveSupportedCity(input.user.city);
  const validDiet = normalizeDietPreference(input.user.diet);
  const basePass = runOrderedCountingPass(input);
  const total = input.dishes.length;

  const firstFailurePercentagesByStage: Record<PolicyStage, number> = {
    city: 0,
    restaurant_open: 0,
    diet: 0,
    allergen: 0,
    dish_cuisine_match: 0,
    price: 0,
    eta: 0,
  };

  let primaryBottleneckStage: PolicyStage | null = null;
  let maxFailures = 0;

  for (const stage of POLICY_EVALUATION_ORDER) {
    const count = basePass.firstFailureCountsByStage[stage];
    firstFailurePercentagesByStage[stage] =
      total > 0 ? Math.round((count / total) * 1000) / 10 : 0;
    if (count > maxFailures) {
      maxFailures = count;
      primaryBottleneckStage = stage;
    }
  }

  const suggestedRelaxations: WhyNothingMatchedRelaxation[] = [];
  const conv = normalizeConversationalConstraints(input.conversation);

  if (basePass.matchedCount === 0) {
    if (input.maxPrice !== undefined && input.maxPrice !== null) {
      const relaxed = runOrderedCountingPass({ ...input, maxPrice: null });
      if (relaxed.matchedCount > 0) {
        suggestedRelaxations.push({
          field: 'max_price',
          description: `Increase or remove the ₹${input.maxPrice} maximum price filter.`,
          resultingMatchCount: relaxed.matchedCount,
        });
      }
    }

    if (conv.maxTotal !== null) {
      const relaxed = runOrderedCountingPass({
        ...input,
        conversation: { ...conv, maxTotal: null },
      });
      if (relaxed.matchedCount > 0) {
        suggestedRelaxations.push({
          field: 'max_total',
          description: `Increase or remove the conversational ₹${conv.maxTotal} budget cap.`,
          resultingMatchCount: relaxed.matchedCount,
        });
      }
    }

    if (conv.maxEtaMinutes !== null) {
      const relaxed = runOrderedCountingPass({
        ...input,
        conversation: { ...conv, maxEtaMinutes: null },
      });
      if (relaxed.matchedCount > 0) {
        suggestedRelaxations.push({
          field: 'max_eta',
          description: `Allow delivery times longer than ${conv.maxEtaMinutes} minutes.`,
          resultingMatchCount: relaxed.matchedCount,
        });
      }
    }

    if (input.search?.cuisine) {
      const relaxed = runOrderedCountingPass({
        ...input,
        search: { ...input.search, cuisine: undefined },
      });
      if (relaxed.matchedCount > 0) {
        suggestedRelaxations.push({
          field: 'cuisine',
          description: `Broaden search beyond "${input.search.cuisine}" cuisine.`,
          resultingMatchCount: relaxed.matchedCount,
        });
      }
    }

    if (input.search?.query) {
      const relaxed = runOrderedCountingPass({
        ...input,
        search: { ...input.search, query: undefined },
      });
      if (relaxed.matchedCount > 0) {
        suggestedRelaxations.push({
          field: 'query',
          description: `Broaden or clear the "${input.search.query}" search term.`,
          resultingMatchCount: relaxed.matchedCount,
        });
      }
    }

    if (input.minRating !== undefined && input.minRating !== null) {
      const relaxed = runOrderedCountingPass({ ...input, minRating: null });
      if (relaxed.matchedCount > 0) {
        suggestedRelaxations.push({
          field: 'min_rating',
          description: `Lower the ${input.minRating}+ minimum restaurant rating requirement.`,
          resultingMatchCount: relaxed.matchedCount,
        });
      }
    }
  }

  const namedRestaurantMismatch =
    basePass.matchedCount === 0
      ? findNamedRestaurantDiagnostic(input.restaurants, input.search?.query, validCity)
      : null;

  let summary: string;
  if (basePass.matchedCount > 0) {
    summary = `Found ${basePass.matchedCount} matching dish(es) out of ${total}.`;
  } else if (namedRestaurantMismatch) {
    if (
      namedRestaurantMismatch.actualCity.trim().toLowerCase() !== validCity.toLowerCase()
    ) {
      summary = `"${namedRestaurantMismatch.restaurantName}" (${namedRestaurantMismatch.restaurantId}) is located in ${namedRestaurantMismatch.actualCity}, while your delivery city is set to ${validCity}. Would you like to update your delivery city in Profile or search ${namedRestaurantMismatch.cuisine} options in ${validCity}?`;
    } else if (!namedRestaurantMismatch.isOpen) {
      summary = `"${namedRestaurantMismatch.restaurantName}" (${namedRestaurantMismatch.restaurantId}) in ${namedRestaurantMismatch.actualCity} is currently closed (open hours: ${namedRestaurantMismatch.openHours}).`;
    } else {
      const bottleneckNote = describeBottleneckNaturally({
        stage: primaryBottleneckStage,
        city: validCity,
        diet: validDiet,
        cuisine: input.search?.cuisine,
        query: input.search?.query,
        maxEtaMinutes: conv.maxEtaMinutes,
        maxPrice: input.maxPrice ?? conv.maxTotal,
      });
      summary = `"${namedRestaurantMismatch.restaurantName}" (${namedRestaurantMismatch.restaurantId}, serves ${namedRestaurantMismatch.cuisine}) is open in ${validCity}, but none of its dishes matched all active filters. ${bottleneckNote}`;
    }
  } else {
    const bottleneckText = describeBottleneckNaturally({
      stage: primaryBottleneckStage,
      city: validCity,
      diet: validDiet,
      cuisine: input.search?.cuisine,
      query: input.search?.query,
      maxEtaMinutes: conv.maxEtaMinutes,
      maxPrice: input.maxPrice ?? conv.maxTotal,
    });
    const relaxationNote =
      suggestedRelaxations.length > 0
        ? ` Suggestion: ${suggestedRelaxations[0].description}`
        : ' Your dietary, allergen, and open-restaurant safety protections remain enforced.';
    summary = `${bottleneckText}${relaxationNote}`;
  }

  return {
    totalDishesEvaluated: total,
    matchedCount: basePass.matchedCount,
    evaluationOrder: POLICY_EVALUATION_ORDER,
    firstFailureCountsByStage: basePass.firstFailureCountsByStage,
    firstFailurePercentagesByStage,
    primaryBottleneckStage,
    hardRestrictionsNeverRelaxed: ['diet', 'allergens', 'restaurant_open'],
    suggestedRelaxations,
    namedRestaurantMismatch,
    summary,
  };
}
