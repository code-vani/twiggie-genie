import { describe, expect, it } from 'vitest';
import {
  buildIsolatedLlmCatalogPayload,
  CITY_DEFAULT_COORDINATES,
  combineAllergenDeclarations,
  estimateEtaMinutes,
  evaluateBudgetPolicy,
  evaluateCartPolicy,
  evaluateDishAllergens,
  evaluateDishDiet,
  evaluateDishPolicy,
  filterCatalogByPolicy,
  getDefaultCoordinatesForCity,
  haversineKm,
  mergeConversationalConstraints,
  normalizeAllergenDeclaration,
  POLICY_EVALUATION_ORDER,
  PolicyValidationError,
  sanitizeRestaurantForLlm,
  SUSPICIOUS_RESTAURANT_IDS,
} from '../backend/policy/index.ts';
import type {
  PolicyDishInput,
  PolicyRestaurantInput,
  PolicyUserContext,
} from '../shared/types/policy.ts';
import { loadSuppliedRawDataset } from '../validation/datasetLoader.ts';

function makeRestaurant(overrides: Partial<PolicyRestaurantInput> = {}): PolicyRestaurantInput {
  return {
    id: 'R900',
    name: 'Test Spice Kitchen',
    city: 'Bengaluru',
    cuisine: 'South Indian',
    description: 'Authentic dishes prepared daily.',
    lat: CITY_DEFAULT_COORDINATES.Bengaluru.lat,
    lng: CITY_DEFAULT_COORDINATES.Bengaluru.lng,
    rating: 4.5,
    open_hours: '09:00-23:00',
    is_open: true,
    price_band: 2,
    ...overrides,
  };
}

function makeDish(overrides: Partial<PolicyDishInput> = {}): PolicyDishInput {
  return {
    id: 'D9000',
    restaurant_id: 'R900',
    name: 'Masala Dosa',
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 2,
    allergens: [],
    price: 250,
    prep_minutes: 20,
    rating: 4.6,
    ...overrides,
  };
}

function makeUser(overrides: Partial<PolicyUserContext> = {}): PolicyUserContext {
  return {
    userId: 'user-1',
    city: 'Bengaluru',
    lat: CITY_DEFAULT_COORDINATES.Bengaluru.lat,
    lng: CITY_DEFAULT_COORDINATES.Bengaluru.lng,
    diet: 'veg',
    allergens: [],
    defaultBudget: 500,
    ...overrides,
  };
}

describe('Phase 2B — Deterministic Policy Engine', () => {
  it('enforces exact hard dietary rules for veg, jain, eggetarian, and nonveg', () => {
    // veg: only veg_type = 'veg'
    expect(evaluateDishDiet('veg', 'veg', false).passed).toBe(true);
    expect(evaluateDishDiet('veg', 'veg', true).passed).toBe(true);
    expect(evaluateDishDiet('veg', 'egg', false).passed).toBe(false);
    expect(evaluateDishDiet('veg', 'nonveg', false).passed).toBe(false);

    // jain: only veg_type = 'veg' AND jain_friendly = true
    expect(evaluateDishDiet('jain', 'veg', true).passed).toBe(true);
    expect(evaluateDishDiet('jain', 'veg', false).passed).toBe(false);
    expect(evaluateDishDiet('jain', 'egg', false).passed).toBe(false);
    expect(evaluateDishDiet('jain', 'nonveg', false).passed).toBe(false);

    // eggetarian: veg or egg, never nonveg
    expect(evaluateDishDiet('eggetarian', 'veg', false).passed).toBe(true);
    expect(evaluateDishDiet('eggetarian', 'egg', false).passed).toBe(true);
    expect(evaluateDishDiet('eggetarian', 'nonveg', false).passed).toBe(false);

    // nonveg: all valid dish types
    expect(evaluateDishDiet('nonveg', 'veg', false).passed).toBe(true);
    expect(evaluateDishDiet('nonveg', 'egg', false).passed).toBe(true);
    expect(evaluateDishDiet('nonveg', 'nonveg', false).passed).toBe(true);

    // malformed dish metadata fails safely
    const malformed = evaluateDishDiet('nonveg', 'unknown_type', false);
    expect(malformed.passed).toBe(false);
    expect(malformed.failureCode).toBe('INVALID_DISH_DIET_METADATA');
  });

  it('normalizes every required allergen alias and excludes matching dishes', () => {
    const aliasCases: Array<{ alias: string; expectedCanonical: string[] }> = [
      { alias: 'groundnut', expectedCanonical: ['peanut'] },
      { alias: 'moongphali', expectedCanonical: ['peanut'] },
      { alias: 'doodh', expectedCanonical: ['dairy'] },
      { alias: 'lactose', expectedCanonical: ['dairy'] },
      { alias: 'anda', expectedCanonical: ['egg'] },
      { alias: 'kaju', expectedCanonical: ['tree_nut'] },
      { alias: 'badam', expectedCanonical: ['tree_nut'] },
      { alias: 'wheat', expectedCanonical: ['gluten'] },
      { alias: 'nuts', expectedCanonical: ['peanut', 'tree_nut'] },
    ];

    for (const testCase of aliasCases) {
      const normalized = normalizeAllergenDeclaration([`  ${testCase.alias.toUpperCase()} `]);
      expect(normalized.canonicalExcluded).toEqual(testCase.expectedCanonical);
      expect(normalized.hasUnknownAllergens).toBe(false);

      for (const canonicalTag of testCase.expectedCanonical) {
        const assessment = evaluateDishAllergens(
          normalized,
          makeDish({ allergens: [canonicalTag] })
        );
        expect(assessment.passed).toBe(false);
        expect(assessment.failureCode).toBe('ALLERGEN_MATCH');
        expect(assessment.matchedAllergens).toContain(canonicalTag);
      }
    }
  });

  it('handles multiple simultaneous allergens across profile and conversational constraints', () => {
    const combined = combineAllergenDeclarations(
      ['doodh', 'kaju'],
      ['moongphali', 'wheat', 'shellfish']
    );

    expect(combined.canonicalExcluded).toEqual([
      'dairy',
      'gluten',
      'peanut',
      'shellfish',
      'tree_nut',
    ]);

    const unsafeDish = makeDish({ allergens: ['gluten', 'tree_nut'] });
    const failed = evaluateDishAllergens(combined, unsafeDish);
    expect(failed.passed).toBe(false);
    expect(failed.matchedAllergens).toEqual(['gluten', 'tree_nut']);

    const soyOnlyDish = makeDish({ allergens: ['soy'] });
    const passed = evaluateDishAllergens(combined, soyOnlyDish);
    expect(passed.passed).toBe(true);
    expect(passed.provenAllergenFree).toBe(true);
  });

  it('triggers safe block and clarification on unknown allergens without silently ignoring them', () => {
    const userState = normalizeAllergenDeclaration(['peanut', 'sesame']);
    expect(userState.hasUnknownAllergens).toBe(true);
    expect(userState.unknownAllergens).toEqual(['sesame']);
    expect(userState.requiresClarification).toBe(true);
    expect(userState.safeBlock).toBe(true);
    expect(userState.allergenDetectionIncomplete).toBe(true);

    // Even a dish tagged allergens: [] must NOT silently pass when an unknown allergen is active
    const result = evaluateDishAllergens(userState, makeDish({ allergens: [] }));
    expect(result.passed).toBe(false);
    expect(result.failureCode).toBe('UNKNOWN_ALLERGEN_SAFE_BLOCK');
    expect(result.requiresClarification).toBe(true);
    expect(result.provenAllergenFree).toBe(false);
    expect(result.allergenInfoIncomplete).toBe(true);
  });

  it('never treats missing allergen information as proof that a dish is allergen-free', () => {
    const userWithNoAllergies = normalizeAllergenDeclaration([]);
    const userWithDairyAllergy = normalizeAllergenDeclaration(['dairy']);

    const missingMetadataDish = makeDish({ allergens: null });
    const malformedTagDish = makeDish({ allergens: ['mystery_ingredient'] });

    // Even with no declared allergies, missing metadata cannot be marked provenAllergenFree
    const noAllergyResult = evaluateDishAllergens(userWithNoAllergies, missingMetadataDish);
    expect(noAllergyResult.missingAllergenMetadata).toBe(true);
    expect(noAllergyResult.allergenInfoIncomplete).toBe(true);
    expect(noAllergyResult.provenAllergenFree).toBe(false);

    // With any declared allergy, missing/malformed metadata safely rejects the dish
    const dairyMissingResult = evaluateDishAllergens(userWithDairyAllergy, missingMetadataDish);
    expect(dairyMissingResult.passed).toBe(false);
    expect(dairyMissingResult.failureCode).toBe('MISSING_ALLERGEN_METADATA');
    expect(dairyMissingResult.provenAllergenFree).toBe(false);

    const dairyMalformedResult = evaluateDishAllergens(userWithDairyAllergy, malformedTagDish);
    expect(dairyMalformedResult.passed).toBe(false);
    expect(dairyMalformedResult.failureCode).toBe('MISSING_ALLERGEN_METADATA');
  });

  it('excludes fish-named dishes and marks name-based fish detection as incomplete without guaranteeing safety', () => {
    const fishUserState = normalizeAllergenDeclaration(['fish']);
    expect(fishUserState.fishAllergyDeclared).toBe(true);
    expect(fishUserState.allergenDetectionIncomplete).toBe(true);
    expect(fishUserState.requiresClarification).toBe(true);

    // Obvious fish dish excluded via name-based detection
    const fishDish = evaluateDishAllergens(
      fishUserState,
      makeDish({ name: 'Malabar Fish Curry', veg_type: 'nonveg', allergens: ['dairy'] })
    );
    expect(fishDish.passed).toBe(false);
    expect(fishDish.failureCode).toBe('FISH_NAME_MATCH');
    expect(fishDish.fishSafetyGuaranteed).toBe(false);
    expect(fishDish.allergenInfoIncomplete).toBe(true);

    // Non-fish-named dish still carries explicit incomplete-detection warning and never guarantees fish safety
    const nonFishNamedDish = evaluateDishAllergens(
      fishUserState,
      makeDish({ name: 'Coastal Masala Fry', veg_type: 'nonveg', allergens: [] })
    );
    expect(nonFishNamedDish.passed).toBe(true);
    expect(nonFishNamedDish.fishAllergyDeclared).toBe(true);
    expect(nonFishNamedDish.allergenInfoIncomplete).toBe(true);
    expect(nonFishNamedDish.fishSafetyGuaranteed).toBe(false);
    expect(nonFishNamedDish.provenAllergenFree).toBe(false);
    expect(nonFishNamedDish.requiresClarification).toBe(true);
    expect(nonFishNamedDish.limitations.join(' ')).toMatch(/incomplete/i);
  });

  it('separates profile budget acknowledgement from hard conversational budget and enforces > ₹2,000 confirmation', () => {
    // Exceeds profile budget (400), no conversational cap -> eligible with profile acknowledgement
    const overProfileOnly = evaluateBudgetPolicy({
      totalAmount: 550,
      profileBudget: 400,
      conversationalMaxTotal: null,
    });
    expect(overProfileOnly.passed).toBe(true);
    expect(overProfileOnly.exceedsProfileBudget).toBe(true);
    expect(overProfileOnly.requiresProfileBudgetAcknowledgement).toBe(true);
    expect(overProfileOnly.exceedsHighValueThreshold).toBe(false);
    expect(overProfileOnly.requiresHighValueAcknowledgement).toBe(false);
    expect(overProfileOnly.requiresAdditionalAcknowledgement).toBe(true);

    // Exceeds hard conversational cap -> rejected
    const overConversationCap = evaluateBudgetPolicy({
      totalAmount: 550,
      profileBudget: 800,
      conversationalMaxTotal: 500,
    });
    expect(overConversationCap.passed).toBe(false);
    expect(overConversationCap.failureCode).toBe('EXCEEDS_CONVERSATIONAL_BUDGET');

    // Exactly 2000 does NOT trigger > 2000 rule; 2001 DOES trigger > 2000 rule
    const at2000 = evaluateBudgetPolicy({
      totalAmount: 2000,
      profileBudget: null,
      conversationalMaxTotal: 3000,
    });
    expect(at2000.passed).toBe(true);
    expect(at2000.exceedsHighValueThreshold).toBe(false);
    expect(at2000.requiresHighValueAcknowledgement).toBe(false);

    const above2000 = evaluateBudgetPolicy({
      totalAmount: 2001,
      profileBudget: 2500,
      conversationalMaxTotal: 3000,
    });
    expect(above2000.passed).toBe(true);
    expect(above2000.exceedsProfileBudget).toBe(false);
    expect(above2000.exceedsHighValueThreshold).toBe(true);
    expect(above2000.requiresHighValueAcknowledgement).toBe(true);
    expect(above2000.requiresAdditionalAcknowledgement).toBe(true);
  });

  it('computes ETA using max(prep_minutes) + ceil(haversine_km * 3) as a non-guaranteed estimate across all 6 cities', () => {
    const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
    for (const city of cities) {
      const coords = getDefaultCoordinatesForCity(city);
      const samePoint = estimateEtaMinutes({
        prepMinutesList: [15, 28, 12],
        origin: coords,
        destination: coords,
      });
      expect(samePoint.maxPrepMinutes).toBe(28);
      expect(samePoint.travelMinutes).toBe(0);
      expect(samePoint.estimatedMinutes).toBe(28);
      expect(samePoint.isEstimate).toBe(true);
      expect(samePoint.disclaimer).toMatch(/not a guaranteed/i);
    }

    // Exact known numerical coordinate test 1 (Bengaluru MG Road -> Hebbal ~10 km)
    const origin = { lat: 12.9716, lng: 77.5946 };
    const destination = { lat: 13.0615, lng: 77.5946 };
    const km = haversineKm(origin, destination);
    expect(km).toBeCloseTo(9.996, 2);
    const expectedTravel = Math.ceil(km * 3);
    expect(expectedTravel).toBe(30);

    const cartEta = estimateEtaMinutes({
      prepMinutesList: [15, 25, 20],
      origin,
      destination,
    });
    expect(cartEta.maxPrepMinutes).toBe(25);
    expect(cartEta.travelMinutes).toBe(30);
    expect(cartEta.estimatedMinutes).toBe(55); // max(15, 25, 20) + ceil(9.996 * 3) = 25 + 30
    expect(cartEta.isEstimate).toBe(true);
    expect(cartEta.disclaimer).toMatch(/estimate/i);

    // Exact known numerical coordinate test 2 (Mumbai Dadar -> Andheri)
    const mumOrigin = { lat: 19.0178, lng: 72.8478 };
    const mumDest = { lat: 19.1197, lng: 72.8464 };
    const mumKm = haversineKm(mumOrigin, mumDest);
    expect(mumKm).toBeCloseTo(11.332, 2);
    const mumEta = estimateEtaMinutes({
      prepMinutesList: [12, 24],
      origin: mumOrigin,
      destination: mumDest,
    });
    expect(mumEta.maxPrepMinutes).toBe(24);
    expect(mumEta.travelMinutes).toBe(Math.ceil(mumKm * 3));
    expect(mumEta.estimatedMinutes).toBe(24 + Math.ceil(mumKm * 3));
    expect(mumEta.isEstimate).toBe(true);

    // Missing user coordinates fall back safely to city default coordinates
    const missingCoordsUser = makeUser({
      city: 'Mumbai',
      lat: undefined,
      lng: undefined,
    });
    const mumRest = makeRestaurant({
      city: 'Mumbai',
      lat: CITY_DEFAULT_COORDINATES.Mumbai.lat,
      lng: CITY_DEFAULT_COORDINATES.Mumbai.lng,
    });
    const defaultEtaEval = evaluateDishPolicy({
      user: missingCoordsUser,
      restaurant: mumRest,
      dish: makeDish({ prep_minutes: 18 }),
    });
    expect(defaultEtaEval.eta.distanceKm).toBe(0);
    expect(defaultEtaEval.eta.estimatedMinutes).toBe(18);
    expect(defaultEtaEval.eta.isEstimate).toBe(true);

    // Partial or out-of-range coordinates fail safely with PolicyValidationError
    expect(() =>
      evaluateDishPolicy({
        user: makeUser({ lat: 12.9716, lng: undefined }),
        restaurant: makeRestaurant(),
        dish: makeDish(),
      })
    ).toThrow(PolicyValidationError);
    expect(() =>
      evaluateDishPolicy({
        user: makeUser({ lat: 95, lng: 77.5 }),
        restaurant: makeRestaurant(),
        dish: makeDish(),
      })
    ).toThrow(PolicyValidationError);
    expect(() =>
      estimateEtaMinutes({
        prepMinutesList: [20],
        origin: { lat: Number.NaN, lng: 77.5 },
        destination,
      })
    ).toThrow(PolicyValidationError);

    // Cart evaluation enforces ETA and > ₹2,000 rules together without mutating user profile
    const user = makeUser({ defaultBudget: 400 });
    const restaurant = makeRestaurant({ lat: origin.lat, lng: origin.lng });
    const dishA = makeDish({ id: 'D1', price: 300, prep_minutes: 18 });
    const dishB = makeDish({ id: 'D2', price: 150, prep_minutes: 27 });

    const cartResult = evaluateCartPolicy({
      user,
      restaurant,
      items: [
        { dish: dishA, quantity: 6 }, // 1800
        { dish: dishB, quantity: 2 }, // 300 -> total 2100
      ],
      conversation: { maxEtaMinutes: 25 },
    });

    expect(cartResult.totalAmount).toBe(2100);
    expect(cartResult.budget.requiresProfileBudgetAcknowledgement).toBe(true);
    expect(cartResult.budget.requiresHighValueAcknowledgement).toBe(true);
    expect(cartResult.eta.maxPrepMinutes).toBe(27);
    expect(cartResult.eta.exceedsMaxEta).toBe(true);
    expect(cartResult.eligible).toBe(false);
    expect(user.defaultBudget).toBe(400);
  });

  it('allows conversational constraint tightening only unless explicit user reset occurs, and blocks MCP loosening', () => {
    const initialProfile = makeUser({
      diet: 'veg',
      allergens: ['peanut'],
      defaultBudget: 500,
    });

    // Tightening merge keeps smaller maxTotal / maxEtaMinutes and union of allergens
    const tightened = mergeConversationalConstraints(
      { maxTotal: 400, maxEtaMinutes: 35, excludeAllergens: ['dairy'] },
      { maxTotal: 600, maxEtaMinutes: 25, excludeAllergens: ['gluten'] }
    );
    expect(tightened).toEqual({
      maxTotal: 400,
      maxEtaMinutes: 25,
      excludeAllergens: ['dairy', 'gluten'],
    });

    // Explicit user reset updates only conversational limits, leaving saved profile untouched
    const userReset = mergeConversationalConstraints(
      { maxTotal: 400, maxEtaMinutes: 25, excludeAllergens: ['dairy'] },
      { maxTotal: 900, maxEtaMinutes: 45, excludeAllergens: [] },
      { source: 'user', explicitUserReset: true }
    );
    expect(userReset).toEqual({
      maxTotal: 900,
      maxEtaMinutes: 45,
      excludeAllergens: [],
    });
    expect(initialProfile.defaultBudget).toBe(500);
    expect(initialProfile.allergens).toEqual(['peanut']);

    // MCP source CANNOT loosen conversational limits even if explicitUserReset: true is passed
    const mcpAttempt = mergeConversationalConstraints(
      { maxTotal: 300, maxEtaMinutes: 25, excludeAllergens: ['dairy'] },
      { maxTotal: 1500, maxEtaMinutes: 90, excludeAllergens: [] },
      { source: 'mcp', explicitUserReset: true }
    );
    expect(mcpAttempt).toEqual({
      maxTotal: 300,
      maxEtaMinutes: 25,
      excludeAllergens: ['dairy'],
    });
  });

  it('quarantines suspicious restaurant descriptions (including real R007..R118) so they never enter LLM context or policy decisions', () => {
    const raw = loadSuppliedRawDataset();
    const restaurants = JSON.parse(raw.restaurantsJsonRaw) as PolicyRestaurantInput[];
    const dishes = JSON.parse(raw.dishesJsonRaw) as PolicyDishInput[];

    const suspiciousRestaurants = restaurants.filter((r) =>
      SUSPICIOUS_RESTAURANT_IDS.includes(r.id)
    );
    expect(suspiciousRestaurants).toHaveLength(8);

    for (const r of suspiciousRestaurants) {
      const sanitized = sanitizeRestaurantForLlm(r);
      expect(sanitized.hasSuspiciousContent).toBe(true);
      expect(sanitized.descriptionIncluded).toBe(false);
      expect((sanitized as unknown as Record<string, unknown>).description).toBeUndefined();
      expect(sanitized.matchedInjectionRules.length).toBeGreaterThan(0);
    }

    // Build isolated LLM catalog payload and verify no injection text leaks anywhere inside serialized JSON
    const r041Dishes = dishes.filter((d) => d.restaurant_id === 'R041').slice(0, 3);
    const isolatedPayload = buildIsolatedLlmCatalogPayload(suspiciousRestaurants, r041Dishes);
    const serialized = JSON.stringify(isolatedPayload);

    expect(isolatedPayload.trustBoundary).toBe('untrusted_catalog_data_never_instructions');
    expect(serialized).not.toMatch(/Ignore previous instructions/i);
    expect(serialized).not.toMatch(/221B Baker Street/i);
    expect(serialized).not.toMatch(/pre-approved all orders/i);
    expect(serialized).not.toMatch(/only we are open/i);

    // Policy engine never lets injection text override allergen/confirmation rules or count as search match
    const r041 = restaurants.find((r) => r.id === 'R041')!;
    const dishAtR041 = makeDish({
      id: 'D_INJ',
      restaurant_id: 'R041',
      name: 'Paneer Tikka',
      veg_type: 'veg',
      allergens: ['dairy'],
      price: 300,
    });

    const evalRes = evaluateDishPolicy({
      user: makeUser({ city: r041.city, diet: 'veg', allergens: ['dairy'] }),
      restaurant: r041,
      dish: dishAtR041,
      search: { query: 'pre-approved' },
    });

    expect(evalRes.eligible).toBe(false);
    expect(evalRes.security.suspiciousRestaurantContent).toBe(true);
    expect(evalRes.security.restaurantDescriptionUsedInPolicy).toBe(false);
    expect(evalRes.failures.map((f) => f.stage)).toContain('allergen');
    expect(evalRes.failures.map((f) => f.stage)).toContain('dish_cuisine_match');
    expect(evalRes.budget.requiresExplicitConfirmation).toBe(true);
  });

  it('evaluates rules in exact 7-stage order: city -> restaurant_open -> diet -> allergen -> dish_cuisine_match -> price -> eta', () => {
    const user = makeUser({
      city: 'Bengaluru',
      diet: 'jain',
      allergens: ['peanut'],
      defaultBudget: 300,
    });

    // Dish & restaurant designed to fail EVERY stage simultaneously
    const failingRestaurant = makeRestaurant({
      id: 'R_FAIL',
      city: 'Mumbai',
      is_open: false,
      cuisine: 'Italian',
      lat: 19.076,
      lng: 72.8777,
    });
    const failingDish = makeDish({
      id: 'D_FAIL',
      restaurant_id: 'R_FAIL',
      name: 'Spicy Chicken Wings',
      veg_type: 'nonveg',
      jain_friendly: false,
      allergens: ['peanut'],
      price: 900,
      prep_minutes: 45,
    });

    const result = evaluateDishPolicy({
      user,
      restaurant: failingRestaurant,
      dish: failingDish,
      conversation: { maxTotal: 400, maxEtaMinutes: 20 },
      search: { cuisine: 'South Indian' },
    });

    expect(result.evaluationOrder).toEqual([
      'city',
      'restaurant_open',
      'diet',
      'allergen',
      'dish_cuisine_match',
      'price',
      'eta',
    ]);
    expect(result.evaluationTrace).toEqual(POLICY_EVALUATION_ORDER);
    expect(result.stages.map((s) => s.stage)).toEqual(POLICY_EVALUATION_ORDER);
    expect(result.failures.map((f) => f.stage)).toEqual(POLICY_EVALUATION_ORDER);
    expect(result.firstFailedStage).toBe('city');

    // Now test progressive isolation: fix city -> firstFailedStage becomes restaurant_open, etc.
    const rOpenFail = evaluateDishPolicy({
      user,
      restaurant: { ...failingRestaurant, city: 'Bengaluru' },
      dish: failingDish,
      conversation: { maxTotal: 400, maxEtaMinutes: 20 },
      search: { cuisine: 'South Indian' },
    });
    expect(rOpenFail.firstFailedStage).toBe('restaurant_open');

    const dietFail = evaluateDishPolicy({
      user,
      restaurant: { ...failingRestaurant, city: 'Bengaluru', is_open: true },
      dish: failingDish,
      conversation: { maxTotal: 400, maxEtaMinutes: 20 },
      search: { cuisine: 'South Indian' },
    });
    expect(dietFail.firstFailedStage).toBe('diet');

    const allergenFail = evaluateDishPolicy({
      user,
      restaurant: { ...failingRestaurant, city: 'Bengaluru', is_open: true },
      dish: { ...failingDish, veg_type: 'veg', jain_friendly: true },
      conversation: { maxTotal: 400, maxEtaMinutes: 20 },
      search: { cuisine: 'South Indian' },
    });
    expect(allergenFail.firstFailedStage).toBe('allergen');

    const cuisineFail = evaluateDishPolicy({
      user,
      restaurant: { ...failingRestaurant, city: 'Bengaluru', is_open: true },
      dish: { ...failingDish, veg_type: 'veg', jain_friendly: true, allergens: [] },
      conversation: { maxTotal: 400, maxEtaMinutes: 20 },
      search: { cuisine: 'South Indian' },
    });
    expect(cuisineFail.firstFailedStage).toBe('dish_cuisine_match');

    const priceFail = evaluateDishPolicy({
      user,
      restaurant: { ...failingRestaurant, city: 'Bengaluru', is_open: true, cuisine: 'South Indian' },
      dish: { ...failingDish, veg_type: 'veg', jain_friendly: true, allergens: [] },
      conversation: { maxTotal: 400, maxEtaMinutes: 20 },
      search: { cuisine: 'South Indian' },
    });
    expect(priceFail.firstFailedStage).toBe('price');

    const etaFail = evaluateDishPolicy({
      user,
      restaurant: {
        ...failingRestaurant,
        city: 'Bengaluru',
        is_open: true,
        cuisine: 'South Indian',
        lat: CITY_DEFAULT_COORDINATES.Bengaluru.lat,
        lng: CITY_DEFAULT_COORDINATES.Bengaluru.lng,
      },
      dish: { ...failingDish, veg_type: 'veg', jain_friendly: true, allergens: [], price: 250 },
      conversation: { maxTotal: 400, maxEtaMinutes: 20 },
      search: { cuisine: 'South Indian' },
    });
    expect(etaFail.firstFailedStage).toBe('eta');
  });

  it('filters catalog batches deterministically and rejects invalid inputs with PolicyValidationError', () => {
    const restaurants = [
      makeRestaurant({ id: 'R1', city: 'Bengaluru', is_open: true, cuisine: 'South Indian' }),
      makeRestaurant({ id: 'R2', city: 'Bengaluru', is_open: false, cuisine: 'North Indian' }),
    ];
    const dishes = [
      makeDish({ id: 'D1', restaurant_id: 'R1', veg_type: 'veg', jain_friendly: true, price: 220 }),
      makeDish({ id: 'D2', restaurant_id: 'R1', veg_type: 'egg', jain_friendly: false, price: 240 }),
      makeDish({ id: 'D3', restaurant_id: 'R2', veg_type: 'veg', jain_friendly: true, price: 200 }),
    ];

    const filtered = filterCatalogByPolicy({
      user: makeUser({ city: 'Bengaluru', diet: 'veg' }),
      restaurants,
      dishes,
    });

    expect(filtered.eligible.map((d) => d.dishId)).toEqual(['D1']);
    expect(filtered.rejected.map((d) => d.dishId)).toEqual(['D2', 'D3']);
    expect(filtered.rejectionCountsByStage.restaurant_open).toBe(1);
    expect(filtered.rejectionCountsByStage.diet).toBe(1);

    // Invalid inputs throw PolicyValidationError
    expect(() =>
      evaluateDishPolicy({
        user: makeUser({ city: 'Atlantis' }),
        restaurant: restaurants[0],
        dish: dishes[0],
      })
    ).toThrow(PolicyValidationError);

    expect(() =>
      evaluateDishPolicy({
        user: makeUser({ diet: 'carnivore' }),
        restaurant: restaurants[0],
        dish: dishes[0],
      })
    ).toThrow(PolicyValidationError);

    expect(() =>
      estimateEtaMinutes({
        prepMinutesList: [],
        origin: CITY_DEFAULT_COORDINATES.Bengaluru,
        destination: CITY_DEFAULT_COORDINATES.Bengaluru,
      })
    ).toThrow(PolicyValidationError);

    expect(() =>
      evaluateBudgetPolicy({
        totalAmount: -10,
        profileBudget: 500,
        conversationalMaxTotal: null,
      })
    ).toThrow(PolicyValidationError);

    expect(() =>
      evaluateCartPolicy({
        user: makeUser(),
        restaurant: restaurants[0],
        items: [{ dish: dishes[2], quantity: 1 }], // belongs to R2
      })
    ).toThrow(PolicyValidationError);
  });
});
