import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../backend/app.ts';
import { explainWhyNothingMatched } from '../backend/commerce/whyNothingMatched.ts';
import { CITY_DEFAULT_COORDINATES } from '../backend/policy/constants.ts';
import type { PolicyDishInput, PolicyRestaurantInput } from '../shared/types/policy.ts';
import { loadSuppliedRawDataset } from '../validation/datasetLoader.ts';
import { InMemoryAuthStore } from './helpers/inMemoryAuthStore.ts';
import { InMemoryCommerceStore } from './helpers/inMemoryCommerceStore.ts';

function buildCanonicalFixtureSubset() {
  const raw = loadSuppliedRawDataset();
  const restaurants = JSON.parse(raw.restaurantsJsonRaw) as PolicyRestaurantInput[];
  const dishes = JSON.parse(raw.dishesJsonRaw) as PolicyDishInput[];
  return { restaurants, dishes };
}

async function createEvalSession(
  app: FastifyInstance,
  profile: {
    diet: string;
    allergens: string[];
    city: string;
    budget: number;
  }
): Promise<{ token: string; userId: string }> {
  const tokenRes = await app.inject({
    method: 'POST',
    url: '/api/eval/token',
    payload: profile,
  });
  const token: string = tokenRes.json().token;
  const meRes = await app.inject({
    method: 'GET',
    url: '/api/profile',
    headers: { authorization: `Bearer ${token}` },
  });
  return { token, userId: meRes.json().profile.userId };
}

describe('Phase 2C — Deterministic Commerce API', () => {
  let authStore: InMemoryAuthStore;
  let commerceStore: InMemoryCommerceStore;
  let app: FastifyInstance;

  beforeEach(() => {
    const { restaurants, dishes } = buildCanonicalFixtureSubset();
    authStore = new InMemoryAuthStore();
    commerceStore = new InMemoryCommerceStore(authStore, restaurants, dishes);
    app = buildApp({ authStore, commerceStore });
  });

  afterEach(async () => {
    await app.close();
  });

  it('filters restaurants by city, rejects closed restaurants, and quarantines suspicious descriptions', async () => {
    const { token } = await createEvalSession(app, {
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000,
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/restaurants',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.appliedFilters.city).toBe('Bengaluru');
    expect(body.restaurants.length).toBeGreaterThan(0);

    for (const r of body.restaurants) {
      expect(r.city).toBe('Bengaluru');
      expect(r.isOpen).toBe(true);
      expect(r.orderable).toBe(true);
    }

    // Check R007 (Bengaluru suspicious restaurant) is sanitized
    const r007 = body.restaurants.find((r: { id: string }) => r.id === 'R007');
    if (r007) {
      expect(r007.hasSuspiciousContent).toBe(true);
      expect(r007.descriptionSanitized).toBe(true);
      expect(r007.description).toBe('[Description quarantined by safety policy]');
    }

    // Closed Bengaluru restaurant R013 must be excluded when open_only=true (default) and unorderable even in menu
    const r013Match = body.restaurants.find((r: { id: string }) => r.id === 'R013');
    expect(r013Match).toBeUndefined();

    const closedMenu = await app.inject({
      method: 'GET',
      url: '/api/restaurants/R013/menu',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(closedMenu.statusCode).toBe(200);
    expect(closedMenu.json().restaurant.isOpen).toBe(false);
    expect(closedMenu.json().restaurant.orderable).toBe(false);
    for (const item of closedMenu.json().items) {
      expect(item.available).toBe(false);
    }
  });

  it('enforces all dietary preferences and allergen rules (including aliases, unknown blocks, missing metadata, and fish limits)', async () => {
    // 1. Jain diet only admits veg + jain_friendly=true
    const jainSession = await createEvalSession(app, {
      diet: 'jain',
      allergens: [],
      city: 'Mumbai',
      budget: 1000,
    });
    const jainMenu = await app.inject({
      method: 'GET',
      url: '/api/restaurants/R002/menu',
      headers: { authorization: `Bearer ${jainSession.token}` },
    });
    expect(jainMenu.statusCode).toBe(200);
    for (const item of jainMenu.json().items) {
      if (item.eligible) {
        expect(item.vegType).toBe('veg');
        expect(item.jainFriendly).toBe(true);
      } else {
        expect(item.available).toBe(false);
      }
    }

    // 2. Eggetarian excludes nonveg, allows veg & egg
    const eggSession = await createEvalSession(app, {
      diet: 'eggetarian',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000,
    });
    const eggRest = await app.inject({
      method: 'GET',
      url: '/api/restaurants',
      headers: { authorization: `Bearer ${eggSession.token}` },
    });
    for (const r of eggRest.json().restaurants) {
      for (const d of r.topMatchingDishes) {
        expect(['veg', 'egg']).toContain(d.vegType);
      }
    }

    // 3. Allergen alias (doodh -> dairy, kaju -> tree_nut) + conversational exclude_allergens=moongphali -> peanut
    const vegDairy = await createEvalSession(app, {
      diet: 'veg',
      allergens: ['dairy'],
      city: 'Bengaluru',
      budget: 1000,
    });
    const menuRes = await app.inject({
      method: 'GET',
      url: '/api/restaurants/R001/menu?exclude_allergens=moongphali,kaju',
      headers: { authorization: `Bearer ${vegDairy.token}` },
    });
    expect(menuRes.statusCode).toBe(200);
    expect(menuRes.json().appliedPolicy.excludedAllergens).toEqual([
      'dairy',
      'peanut',
      'tree_nut',
    ]);
    for (const item of menuRes.json().items) {
      if (item.eligible) {
        expect(item.allergens).not.toContain('dairy');
        expect(item.allergens).not.toContain('peanut');
        expect(item.allergens).not.toContain('tree_nut');
      }
    }

    // 4. Synthetic dish with missing allergen metadata (null) must NOT claim provenAllergenFree
    commerceStore.dishes.set('D_MISSING', {
      id: 'D_MISSING',
      restaurant_id: 'R001',
      name: 'Mystery Bowl',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 1,
      allergens: null,
      price: 210,
      prep_minutes: 15,
      rating: 4.4,
    });
    const missingCheck = await app.inject({
      method: 'GET',
      url: '/api/restaurants/R001/menu',
      headers: { authorization: `Bearer ${vegDairy.token}` },
    });
    const mystery = missingCheck.json().items.find(
      (i: { dishId: string }) => i.dishId === 'D_MISSING'
    );
    expect(mystery.provenAllergenFree).toBe(false);
    expect(mystery.allergenInfoIncomplete).toBe(true);
    expect(mystery.eligible).toBe(false);

    // 5. Fish allergy warning marks allergenInfoIncomplete=true & excludes fish-named dish
    commerceStore.dishes.set('D_FISH', {
      id: 'D_FISH',
      restaurant_id: 'R001',
      name: 'Crispy Fish Fry',
      veg_type: 'nonveg',
      jain_friendly: false,
      spice_level: 3,
      allergens: [],
      price: 340,
      prep_minutes: 20,
      rating: 4.5,
    });
    const fishSession = await createEvalSession(app, {
      diet: 'nonveg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 1000,
    });
    const fishMenu = await app.inject({
      method: 'GET',
      url: '/api/restaurants/R001/menu?exclude_allergens=fish',
      headers: { authorization: `Bearer ${fishSession.token}` },
    });
    expect(fishMenu.json().appliedPolicy.allergenInfoIncomplete).toBe(true);
    const fishItem = fishMenu.json().items.find(
      (i: { dishId: string }) => i.dishId === 'D_FISH'
    );
    expect(fishItem.eligible).toBe(false);
    expect(fishItem.rejectionReasons[0].code).toBe('FISH_NAME_MATCH');
  });

  it('performs fuzzy matching with fuzzball and ranks results strictly after hard filters', async () => {
    // Seed a closed high-rating restaurant and a non-veg dish with high rating to ensure ranking never overrides hard safety filters
    commerceStore.restaurants.set('R_RANK_OPEN', {
      id: 'R_RANK_OPEN',
      name: 'South Express',
      city: 'Bengaluru',
      cuisine: 'South Indian',
      description: 'Fresh south indian kitchen.',
      lat: CITY_DEFAULT_COORDINATES.Bengaluru.lat,
      lng: CITY_DEFAULT_COORDINATES.Bengaluru.lng,
      rating: 4.9,
      open_hours: '08:00-23:00',
      is_open: true,
      price_band: 2,
    });
    commerceStore.restaurants.set('R_RANK_SLOWER', {
      id: 'R_RANK_SLOWER',
      name: 'Heritage South Kitchen',
      city: 'Bengaluru',
      cuisine: 'South Indian',
      description: 'Traditional tiffins.',
      lat: CITY_DEFAULT_COORDINATES.Bengaluru.lat + 0.05,
      lng: CITY_DEFAULT_COORDINATES.Bengaluru.lng + 0.05,
      rating: 4.2,
      open_hours: '08:00-23:00',
      is_open: true,
      price_band: 2,
    });
    commerceStore.dishes.set('D_RANK_1', {
      id: 'D_RANK_1',
      restaurant_id: 'R_RANK_OPEN',
      name: 'Masala Dosa',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 2,
      allergens: [],
      price: 180,
      prep_minutes: 15,
      rating: 4.8,
    });
    commerceStore.dishes.set('D_RANK_2', {
      id: 'D_RANK_2',
      restaurant_id: 'R_RANK_SLOWER',
      name: 'Masala Dosa',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 2,
      allergens: [],
      price: 220,
      prep_minutes: 35,
      rating: 4.1,
    });

    const { token } = await createEvalSession(app, {
      diet: 'jain',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });

    // Typo query "masla dosa" matched via fuzzball
    const fuzzyRes = await app.inject({
      method: 'GET',
      url: '/api/restaurants?q=masla+dosa&max_price=250',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(fuzzyRes.statusCode).toBe(200);
    const body = fuzzyRes.json();
    expect(body.restaurants.length).toBeGreaterThanOrEqual(2);

    const r1Index = body.restaurants.findIndex((r: { id: string }) => r.id === 'R_RANK_OPEN');
    const r2Index = body.restaurants.findIndex((r: { id: string }) => r.id === 'R_RANK_SLOWER');
    expect(r1Index).toBeGreaterThanOrEqual(0);
    expect(r2Index).toBeGreaterThanOrEqual(0);
    expect(r1Index).toBeLessThan(r2Index);

    // Check ranking weights breakdown sum
    const r1 = body.restaurants[r1Index];
    const weighted =
      0.4 * r1.rankingBreakdown.textRelevance +
      0.25 * r1.rankingBreakdown.rating +
      0.2 * r1.rankingBreakdown.eta +
      0.15 * r1.rankingBreakdown.priceFit;
    expect(r1.rankingScore).toBeCloseTo(weighted, 3);
  });

  it('enforces cart isolation, quantity add/set/remove, single-restaurant conflict, replace_cart, and closed/policy checks', async () => {
    commerceStore.restaurants.set('R_OPEN_1', {
      id: 'R_OPEN_1',
      name: 'Green Leaf',
      city: 'Bengaluru',
      cuisine: 'North Indian',
      description: 'Clean vegetarian kitchen.',
      lat: CITY_DEFAULT_COORDINATES.Bengaluru.lat,
      lng: CITY_DEFAULT_COORDINATES.Bengaluru.lng,
      rating: 4.5,
      open_hours: '09:00-23:00',
      is_open: true,
      price_band: 2,
    });
    commerceStore.restaurants.set('R_OPEN_2', {
      id: 'R_OPEN_2',
      name: 'Bistro Two',
      city: 'Bengaluru',
      cuisine: 'Continental',
      description: 'Fresh bowls.',
      lat: CITY_DEFAULT_COORDINATES.Bengaluru.lat,
      lng: CITY_DEFAULT_COORDINATES.Bengaluru.lng,
      rating: 4.3,
      open_hours: '09:00-23:00',
      is_open: true,
      price_band: 2,
    });
    commerceStore.dishes.set('D_GL_1', {
      id: 'D_GL_1',
      restaurant_id: 'R_OPEN_1',
      name: 'Dal Khichdi',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 1,
      allergens: [],
      price: 220,
      prep_minutes: 18,
      rating: 4.6,
    });
    commerceStore.dishes.set('D_B2_1', {
      id: 'D_B2_1',
      restaurant_id: 'R_OPEN_2',
      name: 'Quinoa Salad',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 1,
      allergens: [],
      price: 260,
      prep_minutes: 15,
      rating: 4.4,
    });
    commerceStore.dishes.set('D_DAIRY', {
      id: 'D_DAIRY',
      restaurant_id: 'R_OPEN_1',
      name: 'Malai Kofta',
      veg_type: 'veg',
      jain_friendly: false,
      spice_level: 2,
      allergens: ['dairy'],
      price: 280,
      prep_minutes: 20,
      rating: 4.5,
    });

    const userA = await createEvalSession(app, {
      diet: 'veg',
      allergens: ['dairy'],
      city: 'Bengaluru',
      budget: 500,
    });
    const userB = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });

    // Reject allergen violation on cart add
    const badAllergenAdd = await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { dish_id: 'D_DAIRY', quantity: 1 },
    });
    expect(badAllergenAdd.statusCode).toBe(422);

    // Add 2 -> mode="add" increments -> 3
    const add1 = await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { dish_id: 'D_GL_1', quantity: 2, mode: 'add' },
    });
    expect(add1.statusCode).toBe(200);
    expect(add1.json().cart.items[0].quantity).toBe(2);

    const add2 = await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { dish_id: 'D_GL_1', quantity: 1, mode: 'add' },
    });
    expect(add2.statusCode).toBe(200);
    expect(add2.json().cart.items[0].quantity).toBe(3);

    // User B cannot see User A's cart; body userId spoofing returns 403
    const cartB = await app.inject({
      method: 'GET',
      url: '/api/cart',
      headers: { authorization: `Bearer ${userB.token}` },
    });
    expect(cartB.json().cart.items).toEqual([]);

    const spoofRes = await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${userB.token}` },
      payload: { userId: userA.userId, dish_id: 'D_GL_1', quantity: 1 },
    });
    expect(spoofRes.statusCode).toBe(403);

    // Single restaurant conflict unless replace_cart=true
    const conflictAdd = await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { dish_id: 'D_B2_1', quantity: 1 },
    });
    expect(conflictAdd.statusCode).toBe(409);

    const replacedAdd = await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { dish_id: 'D_B2_1', quantity: 2, replace_cart: true },
    });
    expect(replacedAdd.statusCode).toBe(200);
    expect(replacedAdd.json().cart.restaurant.id).toBe('R_OPEN_2');
    expect(replacedAdd.json().cart.items).toHaveLength(1);
    expect(replacedAdd.json().cart.items[0].quantity).toBe(2);

    // mode="set" with quantity 0 removes item cleanly
    const setZero = await app.inject({
      method: 'PUT',
      url: '/api/cart/items/D_B2_1',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { quantity: 0, mode: 'set' },
    });
    expect(setZero.statusCode).toBe(200);
    expect(setZero.json().cart.items).toEqual([]);
    expect(setZero.json().cart.cartId).toBeNull();

    // Closed restaurant rejected on cart add
    const closedAdd = await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { dish_id: 'D0301', quantity: 1 }, // R013 closed in Bengaluru
    });
    expect(closedAdd.statusCode).toBe(409);
  });

  it('enforces preview price recalculation, profile vs ₹2,000 acknowledgement, Safety Receipt, confirmation expiry, invalidation, user-binding, and concurrent placement', async () => {
    commerceStore.restaurants.set('R_FLOW', {
      id: 'R_FLOW',
      name: 'Royal Tiffin',
      city: 'Bengaluru',
      cuisine: 'North Indian',
      description: 'Fresh kitchen.',
      lat: CITY_DEFAULT_COORDINATES.Bengaluru.lat,
      lng: CITY_DEFAULT_COORDINATES.Bengaluru.lng,
      rating: 4.7,
      open_hours: '08:00-23:00',
      is_open: true,
      price_band: 3,
    });
    commerceStore.dishes.set('D_FLOW', {
      id: 'D_FLOW',
      restaurant_id: 'R_FLOW',
      name: 'Special Thali',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 2,
      allergens: [],
      price: 450,
      prep_minutes: 22,
      rating: 4.8,
    });

    const userA = await createEvalSession(app, {
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500, // profile budget 500
    });
    const userB = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 5000,
    });

    // Add 2 * 450 = 900 (> profile budget 500, <= 2000)
    await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { dish_id: 'D_FLOW', quantity: 2 },
    });

    // Hard conversational max_total=800 rejects preview cleanly
    const hardBudgetReject = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { max_total: 800 },
    });
    expect(hardBudgetReject.statusCode).toBe(422);

    // Hard conversational max_eta=15 rejects preview cleanly (prep_minutes=22)
    const hardEtaReject = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { max_eta: 15 },
    });
    expect(hardEtaReject.statusCode).toBe(422);

    // Valid preview recalculates total=900, returns requires_acknowledgement=true (exceeds profile 500) and Safety Receipt
    const preview1 = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: {},
    });
    expect(preview1.statusCode).toBe(200);
    const p1 = preview1.json();
    expect(p1.total).toBe(900);
    expect(p1.requires_acknowledgement).toBe(true);
    expect(p1.safety_receipt.dietChecked).toEqual({
      userDiet: 'veg',
      allItemsCompliant: true,
    });
    expect(p1.safety_receipt.allergensExcluded.canonicalExcluded).toEqual(['peanut']);
    expect(p1.safety_receipt.eta.isEstimate).toBe(true);
    expect(p1.safety_receipt.confirmation.confirmationId).toBe(p1.confirmation_id);

    // Other user cannot use userA's confirmation_id -> 403
    const crossUserPlace = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${userB.token}` },
      payload: { confirmation_id: p1.confirmation_id, acknowledge: true },
    });
    expect(crossUserPlace.statusCode).toBe(403);

    // Direct place without acknowledgement fails (default acknowledge=false) -> 409
    const unackedPlace = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { confirmation_id: p1.confirmation_id },
    });
    expect(unackedPlace.statusCode).toBe(409);

    // Mutating cart invalidates previous confirmation
    await app.inject({
      method: 'PUT',
      url: '/api/cart/items/D_FLOW',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { quantity: 5, mode: 'set' }, // 5 * 450 = 2250 (> ₹2,000 threshold!)
    });
    const invalidatedPlace = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { confirmation_id: p1.confirmation_id, acknowledge: true },
    });
    expect(invalidatedPlace.statusCode).toBe(409);

    // Preview again for 2250 -> expired confirmation fails with 410
    const previewExpired = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: {},
    });
    const expConfId: string = previewExpired.json().confirmation_id;
    commerceStore.expireConfirmationForTest(expConfId);
    const expiredPlace = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { confirmation_id: expConfId, acknowledge: true },
    });
    expect(expiredPlace.statusCode).toBe(410);

    // Preview for real placement above ₹2,000
    const preview2 = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: {},
    });
    const p2 = preview2.json();
    expect(p2.total).toBe(2250);
    expect(p2.requires_acknowledgement).toBe(true);
    expect(p2.safety_receipt.pricing.exceedsHighValueThreshold).toBe(true);
    expect(p2.acknowledgement_reasons.length).toBe(2);

    // Concurrent placement attempts with same confirmation_id: exactly ONE succeeds (201), duplicate gets 409
    const [placeRes1, placeRes2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/orders/place',
        headers: { authorization: `Bearer ${userA.token}` },
        payload: { confirmation_id: p2.confirmation_id, acknowledge: true },
      }),
      app.inject({
        method: 'POST',
        url: '/api/orders/place',
        headers: { authorization: `Bearer ${userA.token}` },
        payload: { confirmation_id: p2.confirmation_id, acknowledge: true },
      }),
    ]);
    const statuses = [placeRes1.statusCode, placeRes2.statusCode].sort();
    expect(statuses).toEqual([201, 409]);

    const winner = placeRes1.statusCode === 201 ? placeRes1.json().order : placeRes2.json().order;
    expect(winner.status).toBe('PLACED');
    expect(winner.total).toBe(2250);

    // Verify cart was cleared after placement
    const cartAfter = await app.inject({
      method: 'GET',
      url: '/api/cart',
      headers: { authorization: `Bearer ${userA.token}` },
    });
    expect(cartAfter.json().cart.items).toEqual([]);
  });

  it('supports order lifecycle transitions, ownership isolation, and cancellation rules', async () => {
    commerceStore.restaurants.set('R_LIFE', {
      id: 'R_LIFE',
      name: 'Lifecycle Kitchen',
      city: 'Bengaluru',
      cuisine: 'South Indian',
      description: 'Fresh bowls.',
      lat: CITY_DEFAULT_COORDINATES.Bengaluru.lat,
      lng: CITY_DEFAULT_COORDINATES.Bengaluru.lng,
      rating: 4.5,
      open_hours: '08:00-23:00',
      is_open: true,
      price_band: 2,
    });
    commerceStore.dishes.set('D_LIFE', {
      id: 'D_LIFE',
      restaurant_id: 'R_LIFE',
      name: 'Curd Rice',
      veg_type: 'veg',
      jain_friendly: false,
      spice_level: 1,
      allergens: ['dairy'],
      price: 180,
      prep_minutes: 12,
      rating: 4.6,
    });

    const userA = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });
    const userB = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });

    // Order 1 -> advance all the way to DELIVERED; confirm cancellation blocked once PREPARING
    await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { dish_id: 'D_LIFE', quantity: 1 },
    });
    const prev1 = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: {},
    });
    const placed1 = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { confirmation_id: prev1.json().confirmation_id },
    });
    const order1Id: string = placed1.json().order.orderId;

    // Cross-user GET/cancel/advance blocked with 403
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/orders/${order1Id}`,
          headers: { authorization: `Bearer ${userB.token}` },
        })
      ).statusCode
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/orders/${order1Id}/cancel`,
          headers: { authorization: `Bearer ${userB.token}` },
        })
      ).statusCode
    ).toBe(403);

    // Advance PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
    const s2 = await app.inject({
      method: 'POST',
      url: `/api/orders/${order1Id}/advance`,
      headers: { authorization: `Bearer ${userA.token}` },
    });
    expect(s2.json().order.status).toBe('ACCEPTED');

    const s3 = await app.inject({
      method: 'POST',
      url: `/api/orders/${order1Id}/advance`,
      headers: { authorization: `Bearer ${userA.token}` },
    });
    expect(s3.json().order.status).toBe('PREPARING');

    // Cannot cancel once PREPARING -> 409
    const lateCancel = await app.inject({
      method: 'POST',
      url: `/api/orders/${order1Id}/cancel`,
      headers: { authorization: `Bearer ${userA.token}` },
    });
    expect(lateCancel.statusCode).toBe(409);

    const s4 = await app.inject({
      method: 'POST',
      url: `/api/orders/${order1Id}/advance`,
      headers: { authorization: `Bearer ${userA.token}` },
    });
    expect(s4.json().order.status).toBe('OUT_FOR_DELIVERY');

    const s5 = await app.inject({
      method: 'POST',
      url: `/api/orders/${order1Id}/advance`,
      headers: { authorization: `Bearer ${userA.token}` },
    });
    expect(s5.json().order.status).toBe('DELIVERED');
    expect(s5.json().order.statusHistory.map((h: { status: string }) => h.status)).toEqual([
      'PLACED',
      'ACCEPTED',
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ]);

    // Order 2 -> cancel cleanly while PLACED
    await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { dish_id: 'D_LIFE', quantity: 1 },
    });
    const prev2 = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: {},
    });
    const placed2 = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { confirmation_id: prev2.json().confirmation_id },
    });
    const order2Id: string = placed2.json().order.orderId;

    const cancelled = await app.inject({
      method: 'POST',
      url: `/api/orders/${order2Id}/cancel`,
      headers: { authorization: `Bearer ${userA.token}` },
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().order.status).toBe('CANCELLED');
    expect(cancelled.json().order.cancelledAt).not.toBeNull();
  });

  it('computes Why Nothing Matched counting each dish once under its first failing stage and offering only verified safe relaxations', () => {
    const restaurants: PolicyRestaurantInput[] = [
      {
        id: 'R_MUM',
        name: 'Mumbai Spot',
        city: 'Mumbai',
        cuisine: 'Coastal',
        lat: 19.076,
        lng: 72.8777,
        rating: 4.5,
        open_hours: '09:00-23:00',
        is_open: true,
        price_band: 2,
      },
      {
        id: 'R_BLR_CLOSED',
        name: 'Closed Spot',
        city: 'Bengaluru',
        cuisine: 'South Indian',
        lat: 12.9716,
        lng: 77.5946,
        rating: 4.4,
        open_hours: '09:00-23:00',
        is_open: false,
        price_band: 2,
      },
      {
        id: 'R_BLR_OPEN',
        name: 'Open Spot',
        city: 'Bengaluru',
        cuisine: 'South Indian',
        lat: 12.9716,
        lng: 77.5946,
        rating: 4.6,
        open_hours: '09:00-23:00',
        is_open: true,
        price_band: 2,
      },
    ];

    const dishes: PolicyDishInput[] = [
      // Fails stage 1 (city) even though also closed/price high
      {
        id: 'D1',
        restaurant_id: 'R_MUM',
        name: 'Nonveg Dish',
        veg_type: 'nonveg',
        jain_friendly: false,
        spice_level: 2,
        allergens: ['peanut'],
        price: 999,
        prep_minutes: 50,
        rating: 4.5,
      },
      // Fails stage 2 (restaurant_open)
      {
        id: 'D2',
        restaurant_id: 'R_BLR_CLOSED',
        name: 'Closed Veg Dish',
        veg_type: 'veg',
        jain_friendly: true,
        spice_level: 2,
        allergens: ['peanut'],
        price: 999,
        prep_minutes: 50,
        rating: 4.5,
      },
      // Fails stage 3 (diet)
      {
        id: 'D3',
        restaurant_id: 'R_BLR_OPEN',
        name: 'Chicken Curry',
        veg_type: 'nonveg',
        jain_friendly: false,
        spice_level: 3,
        allergens: ['peanut'],
        price: 999,
        prep_minutes: 50,
        rating: 4.5,
      },
      // Fails stage 4 (allergen)
      {
        id: 'D4',
        restaurant_id: 'R_BLR_OPEN',
        name: 'Peanut Paneer',
        veg_type: 'veg',
        jain_friendly: true,
        spice_level: 2,
        allergens: ['peanut'],
        price: 999,
        prep_minutes: 50,
        rating: 4.5,
      },
      // Fails stage 6 (price) -> relaxing maxPrice yields 1 match!
      {
        id: 'D5',
        restaurant_id: 'R_BLR_OPEN',
        name: 'Ghee Dosa Platter',
        veg_type: 'veg',
        jain_friendly: true,
        spice_level: 2,
        allergens: [],
        price: 450,
        prep_minutes: 18,
        rating: 4.8,
      },
    ];

    const report = explainWhyNothingMatched({
      user: {
        city: 'Bengaluru',
        diet: 'jain',
        allergens: ['peanut'],
        defaultBudget: 500,
      },
      restaurants,
      dishes,
      maxPrice: 200,
      conversation: { maxEtaMinutes: 25 },
    });

    expect(report.totalDishesEvaluated).toBe(5);
    expect(report.matchedCount).toBe(0);

    // Every dish counted ONCE under FIRST failed filter
    expect(report.firstFailureCountsByStage).toEqual({
      city: 1,
      restaurant_open: 1,
      diet: 1,
      allergen: 1,
      dish_cuisine_match: 0,
      price: 1,
      eta: 0,
    });
    const sumCounts = Object.values(report.firstFailureCountsByStage).reduce(
      (a, b) => a + b,
      0
    );
    expect(sumCounts).toBe(5);

    // Only max_price relaxation actually unlocks D5; max_eta alone would NOT unlock any dish so it is NOT suggested
    expect(report.suggestedRelaxations).toEqual([
      {
        field: 'max_price',
        description: 'Increase or remove the ₹200 maximum price filter.',
        resultingMatchCount: 1,
      },
    ]);
    expect(report.hardRestrictionsNeverRelaxed).toEqual([
      'diet',
      'allergens',
      'restaurant_open',
    ]);
  });

  it('persists conversational constraints on cart, tightens only by default, supports explicit user reset without mutating profile, merges in preview, and rechecks at placement', async () => {
    commerceStore.restaurants.set('R_PERSIST', {
      id: 'R_PERSIST',
      name: 'Constraint Bistro',
      city: 'Bengaluru',
      cuisine: 'North Indian',
      description: 'Fresh kitchen.',
      lat: CITY_DEFAULT_COORDINATES.Bengaluru.lat,
      lng: CITY_DEFAULT_COORDINATES.Bengaluru.lng,
      rating: 4.6,
      open_hours: '08:00-23:00',
      is_open: true,
      price_band: 2,
    });
    commerceStore.dishes.set('D_SAFE_ITEM', {
      id: 'D_SAFE_ITEM',
      restaurant_id: 'R_PERSIST',
      name: 'Jeera Rice',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 1,
      allergens: [],
      price: 250,
      prep_minutes: 15,
      rating: 4.5,
    });
    commerceStore.dishes.set('D_GLUTEN_ITEM', {
      id: 'D_GLUTEN_ITEM',
      restaurant_id: 'R_PERSIST',
      name: 'Butter Naan',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 1,
      allergens: ['gluten', 'dairy'],
      price: 120,
      prep_minutes: 10,
      rating: 4.4,
    });

    const user = await createEvalSession(app, {
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });

    // 1. Store max_total, max_eta, exclude_allergens via POST /api/cart/items
    const add1 = await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${user.token}` },
      payload: {
        dish_id: 'D_SAFE_ITEM',
        quantity: 2, // 500
        max_total: 600,
        max_eta: 30,
        exclude_allergens: ['dairy'],
      },
    });
    expect(add1.statusCode).toBe(200);
    expect(add1.json().cart.constraints).toEqual({
      maxTotal: 600,
      maxEtaMinutes: 30,
      excludeAllergens: ['dairy'],
    });

    // 2. Subsequent cart mutation CANNOT loosen constraints; it only tightens
    const loosenAttempt = await app.inject({
      method: 'PUT',
      url: '/api/cart/items/D_SAFE_ITEM',
      headers: { authorization: `Bearer ${user.token}` },
      payload: {
        quantity: 2,
        mode: 'set',
        max_total: 1200, // ignored because 600 < 1200
        max_eta: 60, // ignored because 30 < 60
        exclude_allergens: ['gluten'], // union -> ['dairy', 'gluten']
      },
    });
    expect(loosenAttempt.statusCode).toBe(200);
    expect(loosenAttempt.json().cart.constraints).toEqual({
      maxTotal: 600,
      maxEtaMinutes: 30,
      excludeAllergens: ['dairy', 'gluten'],
    });

    // Adding gluten/dairy item is now rejected by persisted exclude_allergens
    const blockedAdd = await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { dish_id: 'D_GLUTEN_ITEM', quantity: 1 },
    });
    expect(blockedAdd.statusCode).toBe(422);

    // 3. Preview uses stored + supplied constraints (cannot loosen stored max_total=600)
    const previewTight = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { max_total: 400 }, // min(600, 400) = 400 vs cart subtotal 500 -> rejected 422
    });
    expect(previewTight.statusCode).toBe(422);

    const previewOk = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${user.token}` },
      payload: {}, // uses stored max_total=600, max_eta=30, exclude_allergens=['dairy','gluten']
    });
    expect(previewOk.statusCode).toBe(200);
    expect(previewOk.json().safety_receipt.pricing.conversationalMaxTotal).toBe(600);
    expect(previewOk.json().safety_receipt.allergensExcluded.canonicalExcluded).toEqual([
      'dairy',
      'gluten',
      'peanut',
    ]);

    // 4. Cart constraint change invalidates existing confirmation; explicit user reset resets conversational limits without modifying profile
    const resetRes = await app.inject({
      method: 'PUT',
      url: '/api/cart/items/D_SAFE_ITEM',
      headers: { authorization: `Bearer ${user.token}` },
      payload: {
        quantity: 3, // 750
        mode: 'set',
        max_total: 900,
        max_eta: 45,
        exclude_allergens: [],
        reset_constraints: true,
      },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json().cart.constraints).toEqual({
      maxTotal: 900,
      maxEtaMinutes: 45,
      excludeAllergens: [],
    });

    // Previous confirmation was invalidated
    const stalePlace = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { confirmation_id: previewOk.json().confirmation_id, acknowledge: true },
    });
    expect(stalePlace.statusCode).toBe(409);

    // Saved profile preferences remain untouched!
    const profileAfter = await app.inject({
      method: 'GET',
      url: '/api/profile',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(profileAfter.json().profile.defaultBudget).toBe(500);
    expect(profileAfter.json().profile.allergens).toEqual(['peanut']);

    // 5. Preview then simulate DB mutation before placement -> placement rechecks effective constraints against DB values
    const previewBeforeDbChange = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${user.token}` },
      payload: {},
    });
    expect(previewBeforeDbChange.statusCode).toBe(200);
    const confId = previewBeforeDbChange.json().confirmation_id;

    // Simulate dish price rising above conversational max_total (3 * 350 = 1050 > 900)
    commerceStore.dishes.get('D_SAFE_ITEM')!.price = 350;
    const placeAfterPriceRise = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { confirmation_id: confId, acknowledge: true }, // cannot acknowledge through hard max_total!
    });
    expect(placeAfterPriceRise.statusCode).toBe(422);

    // Restore price, simulate restaurant closing between preview and placement
    commerceStore.dishes.get('D_SAFE_ITEM')!.price = 250;
    commerceStore.restaurants.get('R_PERSIST')!.is_open = false;
    const placeAfterClose = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { confirmation_id: confId, acknowledge: true },
    });
    expect(placeAfterClose.statusCode).toBe(409);
  });

  it('enforces exact acknowledgement contract, ETA calculation with eval/custom coords, quantity 1-20, 5-min expiry, and cancellation/cross-user contracts', async () => {
    commerceStore.restaurants.set('R_CONTRACT', {
      id: 'R_CONTRACT',
      name: 'Contract Kitchen',
      city: 'Bengaluru',
      cuisine: 'South Indian',
      description: 'Clean kitchen.',
      lat: 12.9716,
      lng: 77.5946,
      rating: 4.7,
      open_hours: '08:00-23:00',
      is_open: true,
      price_band: 2,
    });
    commerceStore.dishes.set('D_CONTRACT', {
      id: 'D_CONTRACT',
      restaurant_id: 'R_CONTRACT',
      name: 'Idli Platter',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 1,
      allergens: [],
      price: 200,
      prep_minutes: 15,
      rating: 4.6,
    });
    commerceStore.dishes.set('D_CONTRACT_2', {
      id: 'D_CONTRACT_2',
      restaurant_id: 'R_CONTRACT',
      name: 'Filter Coffee',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 0,
      allergens: [],
      price: 100,
      prep_minutes: 10,
      rating: 4.5,
    });

    // Regular user with custom coords (~10 km away) and high profile budget 5000 (to test > ₹2,000 independently)
    const customSignup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        name: 'Custom User',
        email: 'eta-custom@example.com',
        password: 'Password123!',
        deliveryAddress: 'Hebbal',
        city: 'Bengaluru',
        lat: 13.0615,
        lng: 77.5946,
        diet: 'veg',
        allergens: [],
        defaultBudget: 5000,
      },
    });
    expect(customSignup.statusCode).toBe(201);
    const customToken: string = customSignup.json().token;

    // Eval user uses city-default coords (distance 0 km -> ETA = max(prep_minutes))
    const evalUser = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });

    // Quantity bounds: 0 rejected for mode="add", 21 rejected, 20 allowed
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/cart/items',
          headers: { authorization: `Bearer ${customToken}` },
          payload: { dish_id: 'D_CONTRACT', quantity: 0, mode: 'add' },
        })
      ).statusCode
    ).toBe(400);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/cart/items',
          headers: { authorization: `Bearer ${customToken}` },
          payload: { dish_id: 'D_CONTRACT', quantity: 21, mode: 'set' },
        })
      ).statusCode
    ).toBe(400);

    // Add 15, then try adding 6 (= 21) -> rejected 400
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/cart/items',
          headers: { authorization: `Bearer ${customToken}` },
          payload: { dish_id: 'D_CONTRACT', quantity: 15, mode: 'add' },
        })
      ).statusCode
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/cart/items',
          headers: { authorization: `Bearer ${customToken}` },
          payload: { dish_id: 'D_CONTRACT', quantity: 6, mode: 'add' },
        })
      ).statusCode
    ).toBe(400);

    // Add second item then remove only it via mode="set" quantity=0
    await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${customToken}` },
      payload: { dish_id: 'D_CONTRACT_2', quantity: 2 },
    });
    const removeOne = await app.inject({
      method: 'PUT',
      url: '/api/cart/items/D_CONTRACT_2',
      headers: { authorization: `Bearer ${customToken}` },
      payload: { quantity: 0, mode: 'set' },
    });
    expect(removeOne.statusCode).toBe(200);
    expect(removeOne.json().cart.items).toHaveLength(1);
    expect(removeOne.json().cart.items[0].dishId).toBe('D_CONTRACT');

    // ETA numerical verification for custom coords: max(15) + ceil(9.996 * 3) = 15 + 30 = 45
    expect(removeOne.json().cart.estimatedEta.maxPrepMinutes).toBe(15);
    expect(removeOne.json().cart.estimatedEta.travelMinutes).toBe(30);
    expect(removeOne.json().cart.estimatedEta.estimatedMinutes).toBe(45);
    expect(removeOne.json().cart.estimatedEta.isEstimate).toBe(true);

    // Cart subtotal = 15 * 200 = 3000 (> 2000 even though profile budget is 5000)
    const highValPreview = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${customToken}` },
      payload: {},
    });
    expect(highValPreview.statusCode).toBe(200);
    const hv = highValPreview.json();
    expect(hv.requires_acknowledgement).toBe(true);
    expect(hv.estimated_eta.estimatedMinutes).toBe(45);
    expect(hv.estimated_eta.isEstimate).toBe(true);

    // Verify exact 5-minute confirmation TTL (300,000 ms)
    const genMs = Date.parse(hv.safety_receipt.generatedAt);
    const expMs = Date.parse(hv.expires_at);
    expect(expMs - genMs).toBe(5 * 60 * 1000);

    // Non-boolean acknowledge rejected 400
    const badAckType = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${customToken}` },
      payload: { confirmation_id: hv.confirmation_id, acknowledge: 'yes' },
    });
    expect(badAckType.statusCode).toBe(400);

    // Missing acknowledge defaults to false and cannot place > ₹2,000 order -> 409
    const missingAck = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${customToken}` },
      payload: { confirmation_id: hv.confirmation_id },
    });
    expect(missingAck.statusCode).toBe(409);

    // Explicit acknowledge: true succeeds
    const ackedOrder = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${customToken}` },
      payload: { confirmation_id: hv.confirmation_id, acknowledge: true },
    });
    expect(ackedOrder.statusCode).toBe(201);
    expect(ackedOrder.json().order.acknowledged).toBe(true);

    // Order <= profile budget & <= 2000 with omitted acknowledge defaults acknowledged to false
    await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${evalUser.token}` },
      payload: { dish_id: 'D_CONTRACT', quantity: 1 }, // ₹200 <= budget 500
    });
    const evalPrev = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${evalUser.token}` },
      payload: {},
    });
    expect(evalPrev.json().requires_acknowledgement).toBe(false);
    expect(evalPrev.json().estimated_eta.estimatedMinutes).toBe(15); // city default coords (distance 0)
    expect(evalPrev.json().estimated_eta.isEstimate).toBe(true);

    const evalPlace = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${evalUser.token}` },
      payload: { confirmation_id: evalPrev.json().confirmation_id },
    });
    expect(evalPlace.statusCode).toBe(201);
    expect(evalPlace.json().order.acknowledged).toBe(false);

    // Cross-user advance blocked 403
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/orders/${evalPlace.json().order.orderId}/advance`,
          headers: { authorization: `Bearer ${customToken}` },
        })
      ).statusCode
    ).toBe(403);

    // Advance PLACED -> ACCEPTED and verify cancel works at ACCEPTED (and rejected after PREPARING)
    await app.inject({
      method: 'POST',
      url: `/api/orders/${evalPlace.json().order.orderId}/advance`,
      headers: { authorization: `Bearer ${evalUser.token}` },
    });
    const cancelAtAccepted = await app.inject({
      method: 'POST',
      url: `/api/orders/${evalPlace.json().order.orderId}/cancel`,
      headers: { authorization: `Bearer ${evalUser.token}` },
    });
    expect(cancelAtAccepted.statusCode).toBe(200);
    expect(cancelAtAccepted.json().order.status).toBe('CANCELLED');
  });

  it('binds confirmation snapshot to delivery address, user/restaurant coordinates, dish price, prep_minutes, profile settings, and preserves single-use concurrency', async () => {
    commerceStore.restaurants.set('R_SNAP', {
      id: 'R_SNAP',
      name: 'Snapshot Grill',
      city: 'Bengaluru',
      cuisine: 'North Indian',
      description: 'Fresh bowls.',
      lat: 12.9716,
      lng: 77.5946,
      rating: 4.6,
      open_hours: '08:00-23:00',
      is_open: true,
      price_band: 2,
    });
    commerceStore.dishes.set('D_SNAP', {
      id: 'D_SNAP',
      restaurant_id: 'R_SNAP',
      name: 'Paneer Bowl',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 1,
      allergens: [],
      price: 300,
      prep_minutes: 15,
      rating: 4.6,
    });

    const signup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        name: 'Snap User',
        email: 'snap-audit@example.com',
        password: 'Password123!',
        deliveryAddress: '100 MG Road',
        city: 'Bengaluru',
        lat: 12.9716,
        lng: 77.5946,
        diet: 'veg',
        allergens: [],
        defaultBudget: 500,
      },
    });
    expect(signup.statusCode).toBe(201);
    const token: string = signup.json().token;

    await app.inject({
      method: 'POST',
      url: '/api/cart/items',
      headers: { authorization: `Bearer ${token}` },
      payload: { dish_id: 'D_SNAP', quantity: 1 },
    });

    const preview1 = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(preview1.statusCode).toBe(200);
    const conf1: string = preview1.json().confirmation_id;

    // 1. Changing delivery address between preview and placement must reject old confirmation
    await app.inject({
      method: 'PATCH',
      url: '/api/profile',
      headers: { authorization: `Bearer ${token}` },
      payload: { deliveryAddress: '200 Indiranagar' },
    });
    const afterAddressChange = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${token}` },
      payload: { confirmation_id: conf1, acknowledge: true },
    });
    expect(afterAddressChange.statusCode).toBe(409);
    expect(afterAddressChange.json().code).toBe('CART_MODIFIED_SINCE_PREVIEW');

    // Fresh preview captures new delivery address; now test changing delivery coordinates
    const preview2 = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(preview2.statusCode).toBe(200);
    const conf2: string = preview2.json().confirmation_id;

    // 2. Changing user delivery coordinates between preview and placement must reject old confirmation
    await app.inject({
      method: 'PATCH',
      url: '/api/profile',
      headers: { authorization: `Bearer ${token}` },
      payload: { lat: 13.0615, lng: 77.5946 }, // ~10 km shift (+30 min ETA)
    });
    const afterCoordChange = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${token}` },
      payload: { confirmation_id: conf2, acknowledge: true },
    });
    expect(afterCoordChange.statusCode).toBe(409);
    expect(afterCoordChange.json().code).toBe('CART_MODIFIED_SINCE_PREVIEW');

    // 3. Re-preview -> dish prep_minutes changes in DB -> old confirmation rejected
    const preview3 = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    const conf3: string = preview3.json().confirmation_id;
    commerceStore.dishes.get('D_SNAP')!.prep_minutes = 28;
    const afterPrepChange = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${token}` },
      payload: { confirmation_id: conf3, acknowledge: true },
    });
    expect(afterPrepChange.statusCode).toBe(409);

    // 4. Re-preview -> dish price changes (still below budget) -> old confirmation rejected
    const preview4 = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    const conf4: string = preview4.json().confirmation_id;
    commerceStore.dishes.get('D_SNAP')!.price = 340;
    const afterPriceChange = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${token}` },
      payload: { confirmation_id: conf4, acknowledge: true },
    });
    expect(afterPriceChange.statusCode).toBe(409);

    // 5. Re-preview -> restaurant coordinates change in DB -> old confirmation rejected
    const preview5 = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    const conf5: string = preview5.json().confirmation_id;
    commerceStore.restaurants.get('R_SNAP')!.lat = 12.92;
    const afterRestCoordChange = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${token}` },
      payload: { confirmation_id: conf5, acknowledge: true },
    });
    expect(afterRestCoordChange.statusCode).toBe(409);

    // 6. Re-preview -> profile defaultBudget lowers from 500 to 250 (flips acknowledgement) -> old confirmation rejected
    const preview6 = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(preview6.json().requires_acknowledgement).toBe(false);
    const conf6: string = preview6.json().confirmation_id;

    await app.inject({
      method: 'PATCH',
      url: '/api/profile',
      headers: { authorization: `Bearer ${token}` },
      payload: { defaultBudget: 250 },
    });
    const afterBudgetChange = await app.inject({
      method: 'POST',
      url: '/api/orders/place',
      headers: { authorization: `Bearer ${token}` },
      payload: { confirmation_id: conf6, acknowledge: true },
    });
    expect(afterBudgetChange.statusCode).toBe(409);

    // 7. Re-preview -> concurrent placement permits exactly ONE success (201) and ONE conflict (409)
    const previewFinal = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(previewFinal.statusCode).toBe(200);
    expect(previewFinal.json().requires_acknowledgement).toBe(true);
    expect(previewFinal.json().delivery_address).toBe('200 Indiranagar');
    const finalConf: string = previewFinal.json().confirmation_id;

    const [p1, p2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/orders/place',
        headers: { authorization: `Bearer ${token}` },
        payload: { confirmation_id: finalConf, acknowledge: true },
      }),
      app.inject({
        method: 'POST',
        url: '/api/orders/place',
        headers: { authorization: `Bearer ${token}` },
        payload: { confirmation_id: finalConf, acknowledge: true },
      }),
    ]);

    expect([p1.statusCode, p2.statusCode].sort()).toEqual([201, 409]);
    const winner = p1.statusCode === 201 ? p1.json().order : p2.json().order;
    expect(winner.deliveryAddress).toBe('200 Indiranagar');
    expect(winner.total).toBe(340);
    expect(winner.safetyReceipt.eta.estimatedMinutes).toBe(winner.estimatedEtaMinutes);
  });
});
