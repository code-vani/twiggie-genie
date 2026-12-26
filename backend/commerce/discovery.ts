import type {
  DiscoveredDishSummary,
  DiscoveredRestaurantDTO,
  DiscoveryQueryOptions,
  MenuDishDTO,
  RestaurantDiscoveryResponse,
  RestaurantMenuResponse,
} from '../../shared/types/commerce.ts';
import type {
  PolicyDishInput,
  PolicyRestaurantInput,
  PolicyUserContext,
} from '../../shared/types/policy.ts';
import {
  combineAllergenDeclarations,
  estimateEtaMinutes,
  evaluateBudgetPolicy,
  evaluateDishAllergens,
  evaluateDishDiet,
  getDefaultCoordinatesForCity,
  normalizeConversationalConstraints,
  normalizeDietPreference,
  POLICY_EVALUATION_ORDER,
  resolveSupportedCity,
  sanitizeRestaurantForLlm,
  validateCoordinates,
} from '../policy/index.ts';
import {
  evaluateRestaurantOpenStatus,
  scoreContextualAffinity,
} from '../agent/contextualRecommendations.ts';
import { CommerceValidationError } from './errors.ts';
import {
  evaluateDiscoverySearchStage,
  explainWhyNothingMatched,
} from './whyNothingMatched.ts';

const DIET_STRICTNESS_RANK: Record<string, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

export function resolveEffectiveStrictDiet(
  profileDietRaw: string,
  requestedDietRaw?: string
) {
  const profileDiet = normalizeDietPreference(profileDietRaw);
  if (!requestedDietRaw || requestedDietRaw.trim() === '') {
    return profileDiet;
  }
  const requestedDiet = normalizeDietPreference(requestedDietRaw);
  if (DIET_STRICTNESS_RANK[requestedDiet] < DIET_STRICTNESS_RANK[profileDiet]) {
    throw new CommerceValidationError(
      `Requested diet "${requestedDiet}" cannot relax saved profile diet "${profileDiet}".`,
      'DIET_RELAXATION_FORBIDDEN'
    );
  }
  return requestedDiet;
}

export function getPublicSafeDescription(restaurant: PolicyRestaurantInput): {
  description: string;
  hasSuspiciousContent: boolean;
  descriptionSanitized: boolean;
} {
  const sanitized = sanitizeRestaurantForLlm(restaurant);
  if (sanitized.hasSuspiciousContent) {
    return {
      description: '[Description quarantined by safety policy]',
      hasSuspiciousContent: true,
      descriptionSanitized: true,
    };
  }
  return {
    description: restaurant.description ?? '',
    hasSuspiciousContent: false,
    descriptionSanitized: false,
  };
}

/**
 * Discovers restaurants and eligible dishes strictly in the 7-stage hard-filter order:
 * 1. city -> 2. restaurant_open -> 3. diet -> 4. allergen -> 5. dish_cuisine_match -> 6. price -> 7. eta
 * Post-filter ranking uses exact weights: Text 40%, Rating 25%, ETA 20%, Price fit 15%.
 */
export function discoverRestaurantsAndDishes(
  user: PolicyUserContext,
  restaurants: PolicyRestaurantInput[],
  dishes: PolicyDishInput[],
  options: DiscoveryQueryOptions = {}
): RestaurantDiscoveryResponse {
  const targetCity = resolveSupportedCity(options.city ?? user.city);
  const effectiveDiet = resolveEffectiveStrictDiet(user.diet, options.diet);
  const userCoords =
    user.lat !== undefined && user.lng !== undefined
      ? validateCoordinates({ lat: user.lat, lng: user.lng }, 'User coordinates')
      : getDefaultCoordinatesForCity(targetCity);

  if (
    options.maxPrice !== undefined &&
    options.maxPrice !== null &&
    (typeof options.maxPrice !== 'number' || !Number.isFinite(options.maxPrice) || options.maxPrice <= 0)
  ) {
    throw new CommerceValidationError('max_price must be a positive finite number.');
  }

  if (
    options.minRating !== undefined &&
    options.minRating !== null &&
    (typeof options.minRating !== 'number' ||
      !Number.isFinite(options.minRating) ||
      options.minRating < 0 ||
      options.minRating > 5)
  ) {
    throw new CommerceValidationError('min_rating must be between 0 and 5.');
  }

  const mergedConstraints = normalizeConversationalConstraints({
    maxTotal: options.constraints?.maxTotal ?? null,
    maxEtaMinutes: options.maxEta ?? options.constraints?.maxEtaMinutes ?? null,
    excludeAllergens: options.constraints?.excludeAllergens ?? [],
  });

  if (
    options.maxEta !== undefined &&
    options.maxEta !== null &&
    options.constraints?.maxEtaMinutes !== undefined &&
    options.constraints?.maxEtaMinutes !== null
  ) {
    mergedConstraints.maxEtaMinutes = Math.min(
      options.maxEta,
      options.constraints.maxEtaMinutes
    );
  }

  const effectiveMaxPrice =
    options.maxPrice !== undefined &&
    options.maxPrice !== null &&
    mergedConstraints.maxTotal !== null
      ? Math.min(options.maxPrice, mergedConstraints.maxTotal)
      : options.maxPrice ?? mergedConstraints.maxTotal;

  const allergenState = combineAllergenDeclarations(
    user.allergens,
    mergedConstraints.excludeAllergens
  );
  const openOnly = options.openOnly ?? true;

  const restaurantMap = new Map<string, PolicyRestaurantInput>();
  for (const r of restaurants) {
    restaurantMap.set(r.id, r);
  }

  const budgetReference = effectiveMaxPrice ?? user.defaultBudget ?? 600;
  const searchCriteria = {
    cuisine: options.cuisine,
    query: options.query,
  };

  interface RankedBucket {
    restaurant: PolicyRestaurantInput;
    dishes: Array<
      DiscoveredDishSummary & {
        etaScore: number;
        priceFitScore: number;
        contextualSortScore: number;
      }
    >;
  }

  const contextualSignals = options.contextualSignals ?? null;

  const restaurantBuckets = new Map<string, RankedBucket>();

  for (const dish of dishes) {
    const restaurant = restaurantMap.get(dish.restaurant_id);
    if (!restaurant) continue;

    // 1. City
    if (restaurant.city.trim().toLowerCase() !== targetCity.toLowerCase()) {
      continue;
    }

    // 2. Restaurant open status
    if (openOnly && restaurant.is_open !== true) {
      continue;
    }

    // 3. Diet
    const dietRes = evaluateDishDiet(effectiveDiet, dish.veg_type, dish.jain_friendly);
    if (!dietRes.passed) {
      continue;
    }

    // 4. Allergen
    const allergenRes = evaluateDishAllergens(allergenState, dish);
    if (!allergenRes.passed) {
      continue;
    }

    // 5. Dish / cuisine match (+ minRating gate if requested)
    const searchRes = evaluateDiscoverySearchStage(restaurant, dish, searchCriteria);
    if (!searchRes.passed) {
      continue;
    }
    if (
      options.minRating !== undefined &&
      options.minRating !== null &&
      restaurant.rating < options.minRating
    ) {
      continue;
    }

    // 6. Price
    if (effectiveMaxPrice !== null) {
      const budgetRes = evaluateBudgetPolicy({
        totalAmount: dish.price,
        profileBudget: user.defaultBudget,
        conversationalMaxTotal: effectiveMaxPrice,
      });
      if (!budgetRes.passed) {
        continue;
      }
    }

    // 7. ETA
    const etaEstimate = estimateEtaMinutes({
      prepMinutesList: [dish.prep_minutes],
      origin: { lat: restaurant.lat, lng: restaurant.lng },
      destination: userCoords,
    });
    if (
      mergedConstraints.maxEtaMinutes !== null &&
      etaEstimate.estimatedMinutes > mergedConstraints.maxEtaMinutes
    ) {
      continue;
    }

    // Post-filter ranking scores in [0, 1]
    const etaScore = Math.max(0, Math.min(1, 1 - etaEstimate.estimatedMinutes / 90));
    const priceRatio = dish.price / Math.max(1, budgetReference);
    const priceFitScore =
      priceRatio <= 1
        ? Math.max(0, Math.min(1, 1 - priceRatio * 0.4))
        : Math.max(0, 1 / (1 + (priceRatio - 1) * 2));
    const ratingScore = Math.max(0, Math.min(1, restaurant.rating / 5));

    const compositeScore =
      Math.round(
        (0.4 * searchRes.textRelevance +
          0.25 * ratingScore +
          0.2 * etaScore +
          0.15 * priceFitScore) *
          10000
      ) / 10000;

    let bucket = restaurantBuckets.get(restaurant.id);
    if (!bucket) {
      bucket = { restaurant, dishes: [] };
      restaurantBuckets.set(restaurant.id, bucket);
    }

    const contextualBonus = contextualSignals
      ? scoreContextualAffinity({
          dishName: dish.name,
          cuisine: restaurant.cuisine,
          isOpen: restaurant.is_open,
          openHours: restaurant.open_hours,
          signals: contextualSignals,
        }).bonus
      : 0;

    bucket.dishes.push({
      dishId: dish.id,
      name: dish.name,
      vegType: dish.veg_type,
      jainFriendly: dish.jain_friendly,
      spiceLevel: dish.spice_level,
      allergens: Array.isArray(dish.allergens) ? [...dish.allergens] : [],
      price: dish.price,
      prepMinutes: dish.prep_minutes,
      rating: dish.rating,
      estimatedEtaMinutes: etaEstimate.estimatedMinutes,
      textRelevanceScore: searchRes.textRelevance,
      compositeScore,
      etaScore,
      priceFitScore,
      contextualSortScore: Math.round((compositeScore + contextualBonus) * 10000) / 10000,
    });
  }

  const restaurantContextualSortScores = new Map<string, number>();
  const restaurantOpenHoursRank = new Map<string, number>();

  const rankedRestaurants: DiscoveredRestaurantDTO[] = Array.from(
    restaurantBuckets.values()
  ).map(({ restaurant, dishes: matchedDishes }) => {
    matchedDishes.sort(
      (a, b) =>
        b.contextualSortScore - a.contextualSortScore ||
        b.compositeScore - a.compositeScore ||
        b.rating - a.rating
    );
    const topDish = matchedDishes[0];
    const ratingScore = Math.round((restaurant.rating / 5) * 10000) / 10000;
    const textScore = topDish.textRelevanceScore;
    const etaScore = Math.round(topDish.etaScore * 10000) / 10000;
    const priceFitScore = Math.round(topDish.priceFitScore * 10000) / 10000;

    const rankingScore =
      Math.round(
        (0.4 * textScore + 0.25 * ratingScore + 0.2 * etaScore + 0.15 * priceFitScore) *
          10000
      ) / 10000;
    const topDishContextualDelta = topDish.contextualSortScore - topDish.compositeScore;
    restaurantContextualSortScores.set(
      restaurant.id,
      Math.round((rankingScore + topDishContextualDelta) * 10000) / 10000
    );
    if (contextualSignals) {
      const openEval = evaluateRestaurantOpenStatus(
        restaurant.is_open,
        restaurant.open_hours,
        contextualSignals.localMinutesOfDay
      );
      restaurantOpenHoursRank.set(
        restaurant.id,
        openEval.withinOpenHours === true ? 2 : openEval.withinOpenHours === null ? 1 : 0
      );
    }

    const safeDesc = getPublicSafeDescription(restaurant);

    return {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: safeDesc.description,
      hasSuspiciousContent: safeDesc.hasSuspiciousContent,
      descriptionSanitized: safeDesc.descriptionSanitized,
      lat: restaurant.lat,
      lng: restaurant.lng,
      rating: restaurant.rating,
      openHours: restaurant.open_hours,
      isOpen: restaurant.is_open,
      orderable: restaurant.is_open === true,
      priceBand: restaurant.price_band,
      estimatedEtaMinutes: topDish.estimatedEtaMinutes,
      etaDisclaimer: 'Estimated delivery time only; not a guaranteed delivery time.',
      rankingScore,
      rankingBreakdown: {
        textRelevance: textScore,
        rating: ratingScore,
        eta: etaScore,
        priceFit: priceFitScore,
      },
      matchingDishCount: matchedDishes.length,
      topMatchingDishes: matchedDishes
        .slice(0, 5)
        .map(({ etaScore: _e, priceFitScore: _p, contextualSortScore: _c, ...d }) => d),
    };
  });

  rankedRestaurants.sort(
    (a, b) =>
      (restaurantOpenHoursRank.get(b.id) ?? 0) -
        (restaurantOpenHoursRank.get(a.id) ?? 0) ||
      (restaurantContextualSortScores.get(b.id) ?? b.rankingScore) -
        (restaurantContextualSortScores.get(a.id) ?? a.rankingScore) ||
      b.rankingScore - a.rankingScore ||
      b.rating - a.rating ||
      a.estimatedEtaMinutes - b.estimatedEtaMinutes ||
      a.id.localeCompare(b.id)
  );

  const whyNothingMatched =
    rankedRestaurants.length === 0
      ? explainWhyNothingMatched({
          user: { ...user, city: targetCity, diet: effectiveDiet },
          restaurants,
          dishes,
          conversation: mergedConstraints,
          search: searchCriteria,
          maxPrice: effectiveMaxPrice,
          minRating: options.minRating,
        })
      : null;

  return {
    appliedFilters: {
      city: targetCity,
      diet: effectiveDiet,
      excludedAllergens: allergenState.canonicalExcluded,
      cuisine: options.cuisine?.trim() || null,
      query: options.query?.trim() || null,
      maxPrice: effectiveMaxPrice,
      minRating: options.minRating ?? null,
      maxEta: mergedConstraints.maxEtaMinutes,
      openOnly,
    },
    evaluationOrder: POLICY_EVALUATION_ORDER,
    allergenLimitations: allergenState.limitations,
    restaurants: rankedRestaurants,
    totalRestaurantsMatched: rankedRestaurants.length,
    whyNothingMatched,
  };
}

export function buildRestaurantMenu(
  user: PolicyUserContext,
  restaurant: PolicyRestaurantInput,
  restaurantDishes: PolicyDishInput[],
  conversationalExcludeAllergens?: string[]
): RestaurantMenuResponse {
  const effectiveDiet = normalizeDietPreference(user.diet);
  const allergenState = combineAllergenDeclarations(
    user.allergens,
    conversationalExcludeAllergens
  );
  const safeDesc = getPublicSafeDescription(restaurant);

  const items: MenuDishDTO[] = restaurantDishes
    .map((dish) => {
      const rejectionReasons: Array<{
        stage: (typeof POLICY_EVALUATION_ORDER)[number];
        code: string;
        message: string;
      }> = [];

      if (restaurant.is_open !== true) {
        rejectionReasons.push({
          stage: 'restaurant_open',
          code: 'RESTAURANT_CLOSED',
          message: `Restaurant "${restaurant.name}" is currently closed.`,
        });
      }

      const dietRes = evaluateDishDiet(
        effectiveDiet,
        dish.veg_type,
        dish.jain_friendly
      );
      if (!dietRes.passed && dietRes.failureCode && dietRes.failureReason) {
        rejectionReasons.push({
          stage: 'diet',
          code: dietRes.failureCode,
          message: dietRes.failureReason,
        });
      }

      const allergenRes = evaluateDishAllergens(allergenState, dish);
      if (!allergenRes.passed && allergenRes.failureCode && allergenRes.failureReason) {
        rejectionReasons.push({
          stage: 'allergen',
          code: allergenRes.failureCode,
          message: allergenRes.failureReason,
        });
      }

      const eligible = rejectionReasons.length === 0;

      return {
        dishId: dish.id,
        restaurantId: dish.restaurant_id,
        name: dish.name,
        price: dish.price,
        vegType: dish.veg_type,
        jainFriendly: dish.jain_friendly,
        allergens: Array.isArray(dish.allergens) ? [...dish.allergens] : null,
        spiceLevel: dish.spice_level,
        rating: dish.rating,
        prepMinutes: dish.prep_minutes,
        available: restaurant.is_open === true && eligible,
        eligible,
        provenAllergenFree: allergenRes.provenAllergenFree,
        allergenInfoIncomplete: allergenRes.allergenInfoIncomplete,
        limitations: allergenRes.limitations,
        rejectionReasons,
      };
    })
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.rating - a.rating || a.dishId.localeCompare(b.dishId));

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: safeDesc.description,
      hasSuspiciousContent: safeDesc.hasSuspiciousContent,
      lat: restaurant.lat,
      lng: restaurant.lng,
      rating: restaurant.rating,
      openHours: restaurant.open_hours,
      isOpen: restaurant.is_open,
      orderable: restaurant.is_open === true,
      priceBand: restaurant.price_band,
    },
    appliedPolicy: {
      diet: effectiveDiet,
      excludedAllergens: allergenState.canonicalExcluded,
      allergenInfoIncomplete:
        allergenState.allergenDetectionIncomplete ||
        items.some((item) => item.allergenInfoIncomplete),
      limitations: Array.from(
        new Set([
          ...allergenState.limitations,
          ...items.flatMap((item) => item.limitations),
        ])
      ),
    },
    items,
  };
}
