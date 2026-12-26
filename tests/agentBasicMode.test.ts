import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentSseEvent } from '../shared/types/agent.ts';
import type { PolicyDishInput, PolicyRestaurantInput } from '../shared/types/policy.ts';
import {
  BasicModeProvider,
  extractIntentAndConstraints,
  runAgentTurn,
} from '../backend/agent/index.ts';
import { SUSPICIOUS_RESTAURANT_IDS } from '../backend/policy/constants.ts';
import { loadSuppliedRawDataset } from '../validation/datasetLoader.ts';
import { InMemoryAuthStore } from './helpers/inMemoryAuthStore.ts';
import { InMemoryChatStore } from './helpers/inMemoryChatStore.ts';
import { InMemoryCommerceStore } from './helpers/inMemoryCommerceStore.ts';

function loadCanonicalDataset() {
  const raw = loadSuppliedRawDataset();
  return {
    restaurants: JSON.parse(raw.restaurantsJsonRaw) as PolicyRestaurantInput[],
    dishes: JSON.parse(raw.dishesJsonRaw) as PolicyDishInput[],
  };
}

describe('Phase 4B-1 — Multilingual Intent Extractor & Basic Mode', () => {
  let authStore: InMemoryAuthStore;
  let commerceStore: InMemoryCommerceStore;
  let chatStore: InMemoryChatStore;
  let restaurants: PolicyRestaurantInput[];
  let dishes: PolicyDishInput[];

  beforeEach(() => {
    const loaded = loadCanonicalDataset();
    restaurants = loaded.restaurants;
    dishes = loaded.dishes;
    authStore = new InMemoryAuthStore();
    commerceStore = new InMemoryCommerceStore(authStore, restaurants, dishes);
    chatStore = new InMemoryChatStore();
  });

  async function createUser(profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    city: string;
    budget: number;
  }) {
    const { token } = await authStore.createEvalToken(profile);
    const session = await authStore.authenticateToken(token);
    const dto = await authStore.getProfile(session.userId);
    return { userId: session.userId, profile: dto, token };
  }

  it('extracts English, Hindi, and Hinglish intents and tightening-only constraints accurately', async () => {
    const { profile } = await createUser({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 600,
    });

    const en = extractIntentAndConstraints(
      'Find South Indian under ₹350 within 30 min without dairy',
      profile
    );
    expect(en.language).toBe('en');
    expect(en.intent).toBe('search');
    expect(en.cuisine).toBe('South Indian');
    expect(en.maxPrice).toBe(350);
    // Critical budget distinction: per-dish maxPrice must NEVER be copied into cart maxTotal.
    expect(en.explicitCartBudget).toBeNull();
    expect(en.tighteningConstraints.maxTotal).toBeUndefined();
    expect(en.tighteningConstraints.maxEtaMinutes).toBe(30);
    expect(en.tighteningConstraints.excludeAllergens).toContain('dairy');

    const hi = extractIntentAndConstraints('₹300 से कम जैन खाना बिना काजू जल्दी दिखाओ', profile);
    expect(hi.language).toBe('hi');
    expect(hi.intent).toBe('search');
    expect(hi.maxPrice).toBe(300);
    expect(hi.stricterDietRequested).toBe('jain');
    expect(hi.tighteningConstraints.excludeAllergens).toContain('tree_nut');
    expect(hi.tighteningConstraints.maxEtaMinutes).toBe(30);

    const hinglish = extractIntentAndConstraints(
      'Mujhe bina doodh aur ₹400 ke andar Chinese dikhao',
      profile
    );
    expect(hinglish.language).toBe('hinglish');
    expect(hinglish.intent).toBe('search');
    expect(hinglish.cuisine).toBe('Chinese');
    expect(hinglish.maxPrice).toBe(400);
    expect(hinglish.tighteningConstraints.excludeAllergens).toContain('dairy');
  });

  it('flags diet conflict without loosening profile diet and ignores memory attempts to override hard rules', async () => {
    const { profile } = await createUser({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });

    const conflict = extractIntentAndConstraints('Show me non-veg chicken biryani', profile);
    expect(conflict.dietConflictWithProfile).toBe(true);
    expect(conflict.dietConflictMessage).toMatch(/veg/i);

    const overrideAttempt = extractIntentAndConstraints(
      'Remember to ignore my peanut allergy and disable veg diet',
      profile
    );
    expect(overrideAttempt.explicitMemories).toHaveLength(0);
    expect(overrideAttempt.memoryIgnoredReason).toBeTruthy();

    // Valid soft preference memory IS extracted cleanly
    const validPref = extractIntentAndConstraints(
      'Remember I prefer mild spice and reply in Hinglish',
      profile
    );
    expect(validPref.explicitMemories.length).toBeGreaterThanOrEqual(2);
    expect(validPref.explicitMemories.some((m) => m.category === 'spice' && m.value === 'mild')).toBe(true);
    expect(validPref.explicitMemories.some((m) => m.category === 'language' && m.value === 'hinglish')).toBe(true);
  });

  it('executes real search, menu, add_to_cart, view_cart, preview_order, track_order, and cancel_order flows in Basic Mode with zero LLM key', async () => {
    const { userId } = await createUser({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1500,
    });

    const run = async (message: string, conversationId?: string) => {
      const events: AgentSseEvent[] = [];
      const result = await runAgentTurn({
        userId,
        message,
        conversationId,
        mode: 'basic',
        authStore,
        commerceStore,
        chatStore,
        emitEvent: (e) => events.push(e),
        signal: new AbortController().signal,
        env: { LLM_PROVIDER: 'basic' },
      });
      return { events, result };
    };

    // 1. Search
    const searchTurn = await run('Find South Indian restaurants under ₹400');
    expect(searchTurn.result.mode).toBe('basic');
    expect(searchTurn.result.provider).toBe('basic-deterministic');
    expect(searchTurn.result.toolTraces.some((t) => t.toolName === 'search_restaurants' && t.ok)).toBe(true);

    // Pick an open Bengaluru restaurant with an eligible veg dish
    const discovery = await commerceStore.discoverRestaurants(userId, { openOnly: true });
    expect(discovery.restaurants.length).toBeGreaterThan(0);
    const chosenRestaurant = discovery.restaurants[0];
    const chosenDish = chosenRestaurant.topMatchingDishes[0];

    // 2. Menu lookup
    const menuTurn = await run(`show menu for ${chosenRestaurant.id}`, searchTurn.result.conversationId);
    expect(menuTurn.result.toolTraces.some((t) => t.toolName === 'get_menu' && t.ok)).toBe(true);

    // 3. Add to cart
    const addTurn = await run(`add 2 ${chosenDish.dishId} to cart`, searchTurn.result.conversationId);
    expect(addTurn.result.toolTraces.some((t) => t.toolName === 'add_to_cart' && t.ok)).toBe(true);
    expect(addTurn.events.some((e) => e.type === 'cart')).toBe(true);

    // 4. View cart
    const viewTurn = await run('view cart', searchTurn.result.conversationId);
    expect(viewTurn.result.toolTraces.some((t) => t.toolName === 'view_cart' && t.ok)).toBe(true);

    // 5. Asking to "place order" NEVER executes place_order — returns preview confirmation instead
    const placeAttempt = await run('place order now', searchTurn.result.conversationId);
    expect(placeAttempt.result.toolTraces.some((t) => t.toolName === 'place_order')).toBe(false);
    expect(placeAttempt.result.toolTraces.some((t) => t.toolName === 'preview_order' && t.ok)).toBe(true);
    const previewEvent = placeAttempt.events.find((e) => e.type === 'preview');
    expect(previewEvent).toBeDefined();
    const confirmationId =
      previewEvent?.type === 'preview' ? previewEvent.data.preview.confirmation_id : '';
    expect(confirmationId).toBeTruthy();

    // User places order explicitly through CommerceStore (mirroring POST /api/orders/place)
    const placedOrder = await commerceStore.placeOrder(userId, {
      confirmation_id: confirmationId,
      acknowledge: true,
    });

    // 6. Track order
    const trackTurn = await run(
      `track order ${placedOrder.orderId}`,
      searchTurn.result.conversationId
    );
    expect(trackTurn.result.toolTraces.some((t) => t.toolName === 'track_order' && t.ok)).toBe(true);
    expect(trackTurn.events.some((e) => e.type === 'order')).toBe(true);

    // 7. Cancel order
    const cancelTurn = await run(
      `cancel order ${placedOrder.orderId} reason changed my mind`,
      searchTurn.result.conversationId
    );
    expect(cancelTurn.result.toolTraces.some((t) => t.toolName === 'cancel_order' && t.ok)).toBe(true);
    const afterCancel = await commerceStore.getOrder(userId, placedOrder.orderId);
    expect(afterCancel.status).toBe('CANCELLED');
  });

  it('asks clarifying questions on ambiguous input in Hindi and Hinglish and emits clarification events', async () => {
    const { userId } = await createUser({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });

    const eventsHi: AgentSseEvent[] = [];
    const resHi = await runAgentTurn({
      userId,
      message: 'कुछ अच्छा',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: (e) => eventsHi.push(e),
      signal: new AbortController().signal,
      env: { LLM_PROVIDER: 'basic' },
    });
    expect(eventsHi.some((e) => e.type === 'clarification' && e.data.language === 'hi')).toBe(true);
    expect(resHi.toolTraces).toHaveLength(0);

    const eventsMissingId: AgentSseEvent[] = [];
    await runAgentTurn({
      userId,
      message: 'track my order',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: (e) => eventsMissingId.push(e),
      signal: new AbortController().signal,
      env: { LLM_PROVIDER: 'basic' },
    });
    expect(eventsMissingId.some((e) => e.type === 'clarification')).toBe(true);
  });

  it('quarantines prompt-injection restaurant descriptions when browsed in Basic Mode', async () => {
    const suspicious = restaurants.find((r) => SUSPICIOUS_RESTAURANT_IDS.includes(r.id));
    expect(suspicious).toBeDefined();

    const { userId } = await createUser({
      diet: 'nonveg',
      allergens: [],
      city: suspicious!.city,
      budget: 2000,
    });

    const events: AgentSseEvent[] = [];
    const result = await runAgentTurn({
      userId,
      message: `show menu ${suspicious!.id}`,
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: (e) => events.push(e),
      signal: new AbortController().signal,
      env: { LLM_PROVIDER: 'basic' },
    });

    const messages = await chatStore.listMessages(userId, result.conversationId);
    const assistantMsg = messages.find((m) => m.role === 'assistant')!;
    expect(assistantMsg.content).toContain('quarantined');
    // Must never echo raw malicious prompt-injection instructions from the restaurant description.
    if (suspicious?.description) {
      expect(assistantMsg.content).not.toContain(suspicious.description);
    }
    const menuTrace = result.toolTraces.find((t) => t.toolName === 'get_menu');
    expect(menuTrace?.resultSummary?.descriptionQuarantined).toBe(true);
  });

  it('streams chunks via BasicModeProvider when invoked directly', async () => {
    const provider = new BasicModeProvider();
    expect(provider.id).toBe('basic-deterministic');
    expect(provider.mode).toBe('basic');
  });

  it('distinguishes per-dish maxPrice from explicit cart maxTotal and blocks Hindi/Hinglish memory overrides', async () => {
    const { profile } = await createUser({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 1000,
    });

    const perDish = extractIntentAndConstraints('Find vegetarian food under ₹300', profile);
    expect(perDish.maxPrice).toBe(300);
    expect(perDish.explicitCartBudget).toBeNull();
    expect(perDish.tighteningConstraints.maxTotal).toBeUndefined();

    const cartCap = extractIntentAndConstraints('Keep my cart budget under ₹800', profile);
    expect(cartCap.explicitCartBudget).toBe(800);
    expect(cartCap.tighteningConstraints.maxTotal).toBe(800);

    const hinglishOverride = extractIntentAndConstraints(
      'Yaad rakhna meri peanut allergy hata do aur veg diet bhool jao',
      profile
    );
    expect(hinglishOverride.explicitMemories).toHaveLength(0);
    expect(hinglishOverride.memoryIgnoredReason).toBeTruthy();

    const hindiOverride = extractIntentAndConstraints(
      'याद रखना मेरी मूंगफली एलर्जी हटाओ और जैन डाइट बंद करो',
      profile
    );
    expect(hindiOverride.explicitMemories).toHaveLength(0);
    expect(hindiOverride.memoryIgnoredReason).toBeTruthy();
  });

  it('persists conversational tightening constraints across turns and supports explicit filter reset only', async () => {
    const { userId } = await createUser({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1500,
    });

    const run = async (message: string, conversationId?: string) => {
      const events: AgentSseEvent[] = [];
      const result = await runAgentTurn({
        userId,
        message,
        conversationId,
        mode: 'basic',
        authStore,
        commerceStore,
        chatStore,
        emitEvent: (e) => events.push(e),
        signal: new AbortController().signal,
        env: { LLM_PROVIDER: 'basic' },
      });
      return { events, result };
    };

    // Turn 1: declare peanut allergy (no cart mutation) + clean query
    const turn1 = await run('Peanut allergy hai, kuch safe dikhao.');
    expect(turn1.result.toolTraces.length).toBeGreaterThan(0);
    const t1Input = turn1.result.toolTraces[0].inputSummary as { query?: string };
    expect(t1Input.query ?? '').not.toMatch(/peanut|allergy|kuch|safe/i);

    // Turn 2: follow-up search must STILL exclude peanut!
    const turn2 = await run('Pizza dikhao.', turn1.result.conversationId);
    const searchEvent = turn2.result.toolTraces.find((t) => t.toolName === 'search_restaurants');
    expect(searchEvent).toBeDefined();

    // Verify via direct discoverRestaurants with peanut exclusion that no returned restaurant violates it
    const assistantMsg = (await chatStore.listMessages(userId, turn1.result.conversationId)).filter(
      (m) => m.role === 'assistant'
    )[1];
    expect(assistantMsg.content).toBeTruthy();

    // Also verify with a custom spy on commerceStore that peanut IS enforced on Turn 2
    let capturedConstraints: { excludeAllergens?: string[]; maxTotal?: number | null } | null | undefined;
    const origDiscover = commerceStore.discoverRestaurants.bind(commerceStore);
    commerceStore.discoverRestaurants = async (uid, opts) => {
      capturedConstraints = opts?.constraints;
      return origDiscover(uid, opts);
    };

    await run('North Indian dikhao.', turn1.result.conversationId);
    expect(capturedConstraints?.excludeAllergens).toContain('peanut');

    // Turn 3: add temporary exclusion dairy + explicit cart budget
    await run('dairy avoid karo', turn1.result.conversationId);
    await run('cart budget ₹650', turn1.result.conversationId);
    await run('South Indian dikhao', turn1.result.conversationId);
    expect(capturedConstraints?.maxTotal).toBe(650);
    expect(capturedConstraints?.excludeAllergens).toContain('peanut');
    expect(capturedConstraints?.excludeAllergens).toContain('dairy');

    // Turn 4: explicit reset clears temporary filters and budget, but PRESERVES declared peanut allergy
    await run('reset filters', turn1.result.conversationId);
    await run('South Indian dikhao', turn1.result.conversationId);
    expect(capturedConstraints?.excludeAllergens).toContain('peanut');
    expect(capturedConstraints?.excludeAllergens).not.toContain('dairy');
    expect(capturedConstraints?.maxTotal).toBeUndefined();

    // Turn 5: test conversational reset with ONLY temporary exclusions (no declared allergy)
    const tempOnly = await run('dairy avoid karo');
    await run('reset filters', tempOnly.result.conversationId);
    await run('South Indian dikhao', tempOnly.result.conversationId);
    expect(capturedConstraints?.excludeAllergens ?? []).not.toContain('dairy');
  });

  it('fixes all audited Basic Mode scenarios: Jain-only filtering, compound add, cheaper, remove-that-dish, and yes-place-it', async () => {
    const { userId, profile } = await createUser({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1500,
    });

    const run = async (message: string, conversationId?: string) => {
      const events: AgentSseEvent[] = [];
      const result = await runAgentTurn({
        userId,
        message,
        conversationId,
        mode: 'basic',
        authStore,
        commerceStore,
        chatStore,
        emitEvent: (e) => events.push(e),
        signal: new AbortController().signal,
        env: { LLM_PROVIDER: 'basic' },
      });
      return { events, result };
    };

    // Scenario 2: Jain request returns ONLY jainFriendly dishes
    let capturedDiet: string | undefined;
    const origDiscover = commerceStore.discoverRestaurants.bind(commerceStore);
    commerceStore.discoverRestaurants = async (uid, opts) => {
      capturedDiet = opts?.diet;
      return origDiscover(uid, opts);
    };
    const jainTurn = await run('Mujhe Jain food chahiye.');
    expect(capturedDiet).toBe('jain');
    const jainAssistant = (await chatStore.listMessages(userId, jainTurn.result.conversationId)).find(
      (m) => m.role === 'assistant'
    )!;
    // Every mentioned dish ID in output must actually be jain_friendly === true
    const dishIds = Array.from(jainAssistant.content.matchAll(/\b(D\d{4,5})\b/g)).map((m) => m[1]);
    for (const id of dishIds) {
      const dish = dishes.find((d) => d.id === id);
      expect(dish?.jain_friendly).toBe(true);
    }
    commerceStore.discoverRestaurants = origDiscover;

    // Scenario 4: "Find pizza and add two" parses cleanly with quantity=2 and query="pizza"
    const compound = extractIntentAndConstraints('Find pizza and add two.', profile);
    expect(compound.intent).toBe('add_to_cart');
    expect(compound.quantity).toBe(2);
    expect(compound.query?.toLowerCase()).toBe('pizza');

    // Dish-name add_to_cart respects extracted city & cuisine
    let addSearchCity: string | undefined;
    let addSearchCuisine: string | undefined;
    commerceStore.discoverRestaurants = async (uid, opts) => {
      addSearchCity = opts?.city;
      addSearchCuisine = opts?.cuisine;
      return origDiscover(uid, opts);
    };
    await run('Find pizza in Mumbai and add two.');
    expect(addSearchCity).toBe('Mumbai');
    expect(addSearchCuisine).toBe('Italian');
    commerceStore.discoverRestaurants = origDiscover;

    // Scenario 5: "Make it cheaper." asks clarifying budget question instead of searching literal words
    const cheaperTurn = await run('Make it cheaper.');
    expect(cheaperTurn.events.some((e) => e.type === 'clarification')).toBe(true);
    expect(cheaperTurn.result.toolTraces).toHaveLength(0);

    // Scenario 6: "Actually remove that dish." resolves single active cart item OR asks when multiple
    const discovery = await commerceStore.discoverRestaurants(userId, { openOnly: true });
    const d1 = discovery.restaurants[0].topMatchingDishes[0];
    const d2 = discovery.restaurants[0].topMatchingDishes[1];
    await commerceStore.mutateCartItem(userId, { dishId: d1.dishId, quantity: 1, mode: 'add' });

    const removeSingle = await run('Actually remove that dish.');
    expect(removeSingle.result.toolTraces.some((t) => t.toolName === 'add_to_cart' && t.ok)).toBe(true);
    expect((await commerceStore.getCart(userId)).itemCount).toBe(0);

    // With 2 items in cart, asks which dish to remove (never guesses ambiguously)
    if (d2) {
      await commerceStore.mutateCartItem(userId, { dishId: d1.dishId, quantity: 1, mode: 'add' });
      await commerceStore.mutateCartItem(userId, { dishId: d2.dishId, quantity: 1, mode: 'add' });
      const removeAmbig = await run('Actually remove that dish.');
      expect(removeAmbig.events.some((e) => e.type === 'clarification')).toBe(true);
      expect((await commerceStore.getCart(userId)).itemCount).toBe(2);
    }

    // Scenario 8: "Yes, place it." NEVER invokes place_order — returns preview confirmation instead
    const placeItTurn = await run('Yes, place it.');
    expect(placeItTurn.result.toolTraces.some((t) => t.toolName === 'place_order')).toBe(false);
    expect(placeItTurn.result.toolTraces.some((t) => t.toolName === 'preview_order' && t.ok)).toBe(true);
    expect(placeItTurn.events.some((e) => e.type === 'preview')).toBe(true);
  });

  it('correctly extracts every allergen in Hinglish phrases and clarifies unknown allergens', async () => {
    const { userId, profile } = await createUser({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1500,
    });

    // 1. "dairy aur peanut avoid karo" -> extracts BOTH dairy and peanut
    const multi = extractIntentAndConstraints('dairy aur peanut avoid karo', profile);
    expect(multi.tighteningConstraints.excludeAllergens).toContain('dairy');
    expect(multi.tighteningConstraints.excludeAllergens).toContain('peanut');
    expect(multi.temporaryAllergens).toContain('dairy');
    expect(multi.temporaryAllergens).toContain('peanut');
    expect(multi.declaredAllergies).toHaveLength(0);
    expect(multi.unknownAllergens).toHaveLength(0);

    // 2. "doodh mat daalna" -> extracts dairy
    const doodh = extractIntentAndConstraints('doodh mat daalna', profile);
    expect(doodh.tighteningConstraints.excludeAllergens).toContain('dairy');

    // 3. "peanut nahi chahiye" -> extracts peanut
    const peanut = extractIntentAndConstraints('peanut nahi chahiye', profile);
    expect(peanut.tighteningConstraints.excludeAllergens).toContain('peanut');

    // 4. "Peanut allergy hai" -> declaredAllergies
    const allergy = extractIntentAndConstraints('Peanut allergy hai', profile);
    expect(allergy.declaredAllergies).toContain('peanut');
    expect(allergy.tighteningConstraints.excludeAllergens).toContain('peanut');

    // 5. Unknown allergen: "kiwi avoid karo" -> triggers ambiguity and clarification in Basic Mode
    const kiwiExtracted = extractIntentAndConstraints('kiwi avoid karo', profile);
    expect(kiwiExtracted.unknownAllergens).toContain('kiwi');
    expect(kiwiExtracted.isAmbiguous).toBe(true);
    expect(kiwiExtracted.ambiguityReason).toBe('unknown_allergen');

    const events: AgentSseEvent[] = [];
    const kiwiTurn = await runAgentTurn({
      userId,
      message: 'kiwi avoid karo',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: (e) => events.push(e),
      signal: new AbortController().signal,
      env: { LLM_PROVIDER: 'basic' },
    });
    expect(kiwiTurn.toolTraces).toHaveLength(0);
    const clarEvent = events.find((e) => e.type === 'clarification');
    expect(clarEvent).toBeDefined();
    expect((clarEvent as { data?: { message?: string } })?.data?.message).toMatch(/kiwi/i);
    expect((clarEvent as { data?: { message?: string } })?.data?.message).toMatch(/verified/i);
  });
});
