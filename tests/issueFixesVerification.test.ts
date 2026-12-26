import type { GoogleGenAI } from '@google/genai';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentSseEvent } from '../shared/types/agent.ts';
import type { PolicyDishInput, PolicyRestaurantInput } from '../shared/types/policy.ts';
import {
  AgentProviderUnavailableError,
  GeminiProvider,
  extractIntentAndConstraints,
  runAgentTurn,
  type AgentModelProvider,
} from '../backend/agent/index.ts';
import { explainWhyNothingMatched, scoreFuzzyCatalogMatch } from '../backend/commerce/whyNothingMatched.ts';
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

function makeAsyncStream(events: Array<Record<string, unknown>>) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const evt of events) {
        yield evt;
      }
    },
  };
}

describe('Targeted Production-Correctness Fixes — All 8 E2E Verification Scenarios', () => {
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

  it('Scenario 1 & 6: Inspects Dosa Co 87 (Delhi, Desserts) for Delhi nonveg+dairy-free user without inventing South Indian cuisine', async () => {
    const { userId, profile } = await createUser({
      diet: 'nonveg',
      allergens: ['dairy'],
      city: 'Delhi',
      budget: 1200,
    });

    const msg = 'Inspect dishes and recommendations from Dosa Co 87';
    const extracted = extractIntentAndConstraints(msg, profile);
    expect(extracted.restaurantName).toBe('Dosa Co 87');
    expect(extracted.cuisine).toBeNull();
    expect(extracted.query).toBe('Dosa Co 87');

    // Direct digit guard ensures Dosa Co 25 never fuzzy-matches "Dosa Co 87"
    expect(
      scoreFuzzyCatalogMatch(
        'Dosa Co 87',
        { name: 'Dosa Co 25', cuisine: 'North Indian' },
        { name: 'Paneer Tikka' }
      ).matched
    ).toBe(false);

    const events: AgentSseEvent[] = [];
    const res = await runAgentTurn({
      userId,
      message: msg,
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: (e) => events.push(e),
      signal: new AbortController().signal,
      env: { LLM_PROVIDER: 'basic' },
    });

    expect(res.mode).toBe('basic');
    const searchTrace = res.toolTraces.find((t) => t.toolName === 'search_restaurants');
    expect(searchTrace?.ok).toBe(true);
    expect((searchTrace?.inputSummary as { cuisine?: string })?.cuisine).toBeUndefined();
    expect((searchTrace?.inputSummary as { query?: string })?.query).toBe('Dosa Co 87');

    const menuTrace = res.toolTraces.find((t) => t.toolName === 'get_menu');
    expect(menuTrace?.ok).toBe(true);
    expect((menuTrace?.inputSummary as { restaurant_id?: string })?.restaurant_id).toBe('R087');

    const msgs = await chatStore.listMessages(userId, res.conversationId);
    const assistant = msgs.find((m) => m.role === 'assistant')!;
    expect(assistant.content).toContain('Dosa Co 87');
    expect(assistant.content).toContain('R087');
    expect(assistant.content).toContain('Desserts');
    expect(assistant.content).toContain('Delhi');
    // Must recommend safe dairy-free Peanut Chikki dishes (D2155..D2175)
    expect(assistant.content).toMatch(/D2155|D2160|D2161|D2165|D2175/);
  });

  it('Scenario 2: Named restaurant in another city (Dosa Co 25 in Bengaluru vs Delhi user) explains mismatch & asks about changing city', async () => {
    const { userId } = await createUser({
      diet: 'nonveg',
      allergens: ['dairy'],
      city: 'Delhi',
      budget: 1200,
    });

    const events: AgentSseEvent[] = [];
    const res = await runAgentTurn({
      userId,
      message: 'Inspect dishes and recommendations from Dosa Co 25',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: (e) => events.push(e),
      signal: new AbortController().signal,
      env: { LLM_PROVIDER: 'basic' },
    });

    // Must not repeat identical failing search_restaurants calls
    expect(res.toolTraces.filter((t) => t.toolName === 'search_restaurants')).toHaveLength(1);
    const clarEvent = events.find((e) => e.type === 'clarification');
    expect(clarEvent).toBeDefined();

    const msgs = await chatStore.listMessages(userId, res.conversationId);
    const assistant = msgs.find((m) => m.role === 'assistant')!;
    expect(assistant.content).toContain('Dosa Co 25');
    expect(assistant.content).toContain('Bengaluru');
    expect(assistant.content).toContain('Delhi');
    expect(assistant.content).toMatch(/change|Profile/i);
    // Natural language only — never leak raw stage counts like "city=2500"
    expect(assistant.content).not.toMatch(/city=\d+/);
    expect(assistant.content).not.toMatch(/dish_cuisine_match=\d+/);
  });

  it('Scenario 3 & 4: Cuisine search without restaurant name and dairy exclusion work deterministically with natural zero-result explanation', async () => {
    const { userId, profile } = await createUser({
      diet: 'nonveg',
      allergens: [],
      city: 'Delhi',
      budget: 1200,
    });

    const ext = extractIntentAndConstraints('Show South Indian restaurants under ₹400 without dairy', profile);
    expect(ext.restaurantName).toBeNull();
    expect(ext.cuisine).toBe('South Indian');
    expect(ext.tighteningConstraints.excludeAllergens).toContain('dairy');

    let capturedAllergens: string[] | undefined;
    const origDiscover = commerceStore.discoverRestaurants.bind(commerceStore);
    commerceStore.discoverRestaurants = async (uid, opts) => {
      capturedAllergens = opts?.constraints?.excludeAllergens;
      return origDiscover(uid, opts);
    };

    const res = await runAgentTurn({
      userId,
      message: 'Show South Indian restaurants under ₹400 without dairy',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: () => {},
      signal: new AbortController().signal,
      env: { LLM_PROVIDER: 'basic' },
    });
    expect(capturedAllergens).toContain('dairy');
    expect(res.toolTraces.some((t) => t.toolName === 'search_restaurants' && t.ok)).toBe(true);

    // Zero-result whyNothingMatched summary is natural language without raw stage count dumps
    const impossible = explainWhyNothingMatched({
      user: { city: 'Delhi', diet: 'jain', allergens: ['dairy', 'peanut'], defaultBudget: 500 },
      restaurants,
      dishes,
      search: { cuisine: 'South Indian' },
      maxPrice: 50,
    });
    expect(impossible.matchedCount).toBe(0);
    expect(impossible.summary).not.toMatch(/city=\d+/);
    expect(impossible.summary).not.toMatch(/allergen=\d+/);
  });

  it('Scenario 5: Dish violating user diet (chicken / egg on veg profile) blocks diet relaxation and skips failing search', async () => {
    const { userId, profile } = await createUser({
      diet: 'veg',
      allergens: [],
      city: 'Delhi',
      budget: 1000,
    });

    const eggIntent = extractIntentAndConstraints('Show me egg biryani', profile);
    expect(eggIntent.dietConflictWithProfile).toBe(true);

    // Eggless / bina anda must NOT trigger diet conflict for veg user
    const safeEggless = extractIntentAndConstraints('bina anda cake dikhao', profile);
    expect(safeEggless.dietConflictWithProfile).toBe(false);
    expect(safeEggless.tighteningConstraints.excludeAllergens).toContain('egg');

    const cartAddIntent = extractIntentAndConstraints('Add 2 of D2155 to my cart', profile);
    expect(cartAddIntent.intent).toBe('add_to_cart');
    expect(cartAddIntent.dishId).toBe('D2155');
    expect(cartAddIntent.quantity).toBe(2);

    const res = await runAgentTurn({
      userId,
      message: 'Order chicken biryani',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: () => {},
      signal: new AbortController().signal,
      env: { LLM_PROVIDER: 'basic' },
    });
    expect(res.toolTraces).toHaveLength(0);
    const msgs = await chatStore.listMessages(userId, res.conversationId);
    const assistant = msgs.find((m) => m.role === 'assistant')!;
    expect(assistant.content).toMatch(/Profile/i);
    expect(assistant.content).not.toContain('No matching');
  });

  it('Scenario 7: Rejects Zod-invalid tool args before execution AND supports real Interactions API streams omitting interaction.steps', async () => {
    const { userId } = await createUser({
      diet: 'nonveg',
      allergens: ['dairy'],
      city: 'Delhi',
      budget: 1200,
    });

    // 7a: Stream omits `interaction.steps` on `interaction.completed` (real gemini-helium behavior!)
    let round = 0;
    const validOmittedStepsClient = {
      interactions: {
        create: async () => {
          round++;
          if (round === 1) {
            return makeAsyncStream([
              { event_type: 'step.start', index: 0, step: { type: 'thought' } },
              { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 'sig-r1' } },
              { event_type: 'step.stop', index: 0 },
              {
                event_type: 'step.start',
                index: 1,
                step: { type: 'function_call', id: 'fc-dosa', name: 'search_restaurants', arguments: {} },
              },
              {
                event_type: 'step.delta',
                index: 1,
                delta: { type: 'arguments_delta', arguments: '{"query":"Dosa Co 87","open_only":true}' },
              },
              { event_type: 'step.stop', index: 1 },
              {
                event_type: 'interaction.completed',
                interaction: { id: 'int-live-like', status: 'requires_action' }, // steps omitted!
              },
            ]);
          }
          return makeAsyncStream([
            { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Dosa Co 87 (R087) is open in Delhi.' } },
            { event_type: 'interaction.completed', interaction: { id: 'int-done', status: 'completed' } },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const liveLikeProvider = new GeminiProvider({
      apiKey: 'test-key',
      clientFactory: () => validOmittedStepsClient,
    });

    const okTurn = await runAgentTurn({
      userId,
      message: 'Inspect dishes and recommendations from Dosa Co 87',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: liveLikeProvider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });
    expect(okTurn.fallbackUsed).toBe(false);
    expect(okTurn.mode).toBe('llm');
    expect(okTurn.toolTraces[0].toolName).toBe('search_restaurants');
    expect((okTurn.toolTraces[0].inputSummary as { query?: string })?.query).toBe('Dosa Co 87');

    // 7b: Schema-invalid tool args (e.g., negative quantity & unknown key) fail closed BEFORE executeTool
    const invalidSchemaClient = {
      interactions: {
        create: async () =>
          makeAsyncStream([
            {
              event_type: 'step.start',
              index: 0,
              step: { type: 'function_call', id: 'fc-bad-schema', name: 'add_to_cart', arguments: {} },
            },
            {
              event_type: 'step.delta',
              index: 0,
              delta: { type: 'arguments_delta', arguments: '{"dish_id":"D2155","quantity":-3,"hack":true}' },
            },
            { event_type: 'step.stop', index: 0 },
            { event_type: 'interaction.completed', interaction: { id: 'int-bad-zod', status: 'requires_action' } },
          ]),
      },
    } as unknown as GoogleGenAI;

    const invalidSchemaProvider = new GeminiProvider({
      apiKey: 'test-key',
      clientFactory: () => invalidSchemaClient,
      maxRetries: 0,
    });

    const fallbackTurn = await runAgentTurn({
      userId,
      message: 'help',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: invalidSchemaProvider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });
    expect(fallbackTurn.fallbackUsed).toBe(true);
    expect(fallbackTurn.mode).toBe('basic');
    expect(fallbackTurn.toolTraces.some((t) => t.toolName === 'add_to_cart')).toBe(false);
    const msgs = await chatStore.listMessages(userId, fallbackTurn.conversationId);
    expect(msgs.find((m) => m.role === 'system_note')?.content).toContain('LLM_MALFORMED_TOOL_ARGS');
  });

  it('Scenario 8: Uncertain mutating tool timeout (UNKNOWN_PENDING) never blindly replays Basic Mode', async () => {
    const { userId } = await createUser({
      diet: 'nonveg',
      allergens: ['dairy'],
      city: 'Delhi',
      budget: 1500,
    });

    // Simulate a hung add_to_cart call that hits toolTimeoutMs (TOOL_TIMEOUT), then LLM fails
    const origMutate = commerceStore.mutateCartItem.bind(commerceStore);
    let mutateCalls = 0;
    commerceStore.mutateCartItem = async () => {
      mutateCalls += 1;
      return new Promise(() => {}); // hangs past toolTimeoutMs
    };

    const uncertainMutationProvider: AgentModelProvider = {
      id: 'gemini:gemini-helium',
      mode: 'llm',
      async runTurn(params) {
        await params.executeTool({
          callId: 'mut-timeout-1',
          toolName: 'add_to_cart',
          args: { dish_id: 'D2155', quantity: 1, mode: 'add' },
        });
        throw new AgentProviderUnavailableError('LLM_TIMEOUT', 'Timed out', {
          statusCode: 504,
          retryable: true,
        });
      },
    };

    try {
      const res = await runAgentTurn({
        userId,
        message: 'add 1 D2155 to cart',
        mode: 'llm',
        toolTimeoutMs: 60,
        authStore,
        commerceStore,
        chatStore,
        agentProvider: uncertainMutationProvider,
        emitEvent: () => {},
        signal: new AbortController().signal,
      });

      // Must NOT replay Basic Mode add_to_cart -> mutateCartItem called only ONCE
      expect(mutateCalls).toBe(1);
      expect(res.fallbackUsed).toBe(true);
      expect(res.provider).toBe('orchestrator-safe-summary');

      const msgs = await chatStore.listMessages(userId, res.conversationId);
      const note = msgs.find((m) => m.role === 'system_note');
      expect(note?.content).toContain('UNKNOWN_PENDING');
      expect(note?.metadata.uncertainMutationPending).toBe(true);
      const assistant = msgs.find((m) => m.role === 'assistant');
      expect(assistant?.content).toContain('UNKNOWN_PENDING');
    } finally {
      commerceStore.mutateCartItem = origMutate;
    }
  });

  it('Scenario 9: Normalizes harmless tool-arg variations (null optionals, stringified numbers/booleans) while rejecting unknown tools/fields', async () => {
    const { userId } = await createUser({
      diet: 'nonveg',
      allergens: ['dairy'],
      city: 'Delhi',
      budget: 1500,
    });

    let round = 0;
    const normalizeClient = {
      interactions: {
        create: async () => {
          round++;
          if (round === 1) {
            return makeAsyncStream([
              {
                event_type: 'step.start',
                index: 0,
                step: { type: 'function_call', id: 'fc-norm-1', name: 'search_restaurants', arguments: {} },
              },
              {
                event_type: 'step.delta',
                index: 0,
                delta: {
                  type: 'arguments_delta',
                  arguments: '{"query":"Dosa Co 87","cuisine":null,"city":"","max_price":"500","open_only":"true"}',
                },
              },
              {
                event_type: 'step.start',
                index: 1,
                step: { type: 'function_call', id: 'fc-norm-2', name: 'add_to_cart', arguments: {} },
              },
              {
                event_type: 'step.delta',
                index: 1,
                delta: {
                  type: 'arguments_delta',
                  arguments: '{"dish_id":" d2155 ","quantity":"2","mode":"set","replace_cart":null}',
                },
              },
              { event_type: 'interaction.completed', interaction: { id: 'int-norm-1', status: 'requires_action' } },
            ]);
          }
          return makeAsyncStream([
            { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Added 2 of D2155 after checking Dosa Co 87.' } },
            { event_type: 'interaction.completed', interaction: { id: 'int-norm-2', status: 'completed' } },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const okProvider = new GeminiProvider({
      apiKey: 'test-key',
      clientFactory: () => normalizeClient,
      maxRetries: 0,
    });

    const okTurn = await runAgentTurn({
      userId,
      message: 'Add 2 D2155 from Dosa Co 87',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: okProvider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });

    expect(okTurn.fallbackUsed).toBe(false);
    expect(okTurn.toolTraces).toHaveLength(2);
    const searchSummary = okTurn.toolTraces[0].inputSummary as Record<string, unknown>;
    expect(searchSummary.query).toBe('Dosa Co 87');
    expect(searchSummary.max_price).toBe(500);
    expect(searchSummary.open_only).toBe(true);
    expect('cuisine' in searchSummary).toBe(false);
    const addSummary = okTurn.toolTraces[1].inputSummary as Record<string, unknown>;
    expect(addSummary.dish_id).toBe('D2155');
    expect(addSummary.quantity).toBe(2);

    // Unknown tool name must still fail closed with LLM_MALFORMED_TOOL_ARGS
    const unknownToolClient = {
      interactions: {
        create: async () =>
          makeAsyncStream([
            { event_type: 'step.start', index: 0, step: { type: 'function_call', id: 'fc-unk', name: 'place_order_direct', arguments: {} } },
            { event_type: 'step.delta', index: 0, delta: { type: 'arguments_delta', arguments: '{"ok":true}' } },
            { event_type: 'interaction.completed', interaction: { id: 'int-unk', status: 'requires_action' } },
          ]),
      },
    } as unknown as GoogleGenAI;

    const unknownProvider = new GeminiProvider({
      apiKey: 'test-key',
      clientFactory: () => unknownToolClient,
      maxRetries: 0,
    });
    const badTurn = await runAgentTurn({
      userId,
      message: 'help',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: unknownProvider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });
    expect(badTurn.fallbackUsed).toBe(true);
    const msgs = await chatStore.listMessages(userId, badTurn.conversationId);
    expect(msgs.find((m) => m.role === 'system_note')?.content).toContain('LLM_MALFORMED_TOOL_ARGS');
  });

  it('Scenario 10: Deduplicates repeat get_menu calls per turn, compacts menu payloads for model input, and runs read-only calls concurrently', async () => {
    const { userId } = await createUser({
      diet: 'nonveg',
      allergens: ['dairy'],
      city: 'Delhi',
      budget: 1200,
    });

    const recordedInputs: Array<Array<Record<string, unknown>>> = [];
    let round = 0;
    const dedupClient = {
      interactions: {
        create: async (params: Record<string, unknown>) => {
          round++;
          recordedInputs.push(params.input as Array<Record<string, unknown>>);
          if (round === 1) {
            return makeAsyncStream([
              { event_type: 'step.start', index: 0, step: { type: 'function_call', id: 'fc-m1', name: 'get_menu', arguments: {} } },
              { event_type: 'step.delta', index: 0, delta: { type: 'arguments_delta', arguments: '{"restaurant_id":"R087"}' } },
              { event_type: 'step.start', index: 1, step: { type: 'function_call', id: 'fc-vc', name: 'view_cart', arguments: {} } },
              { event_type: 'step.stop', index: 1 },
              { event_type: 'interaction.completed', interaction: { id: 'int-dedup-1', status: 'requires_action' } },
            ]);
          }
          if (round === 2) {
            // Model repeats get_menu(R087) -> must be served from per-turn cache without executing MCP again
            return makeAsyncStream([
              { event_type: 'step.start', index: 0, step: { type: 'function_call', id: 'fc-m2', name: 'get_menu', arguments: {} } },
              { event_type: 'step.delta', index: 0, delta: { type: 'arguments_delta', arguments: '{"restaurant_id":"r087"}' } },
              { event_type: 'interaction.completed', interaction: { id: 'int-dedup-2', status: 'requires_action' } },
            ]);
          }
          return makeAsyncStream([
            { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Reviewed R087 menu cleanly.' } },
            { event_type: 'interaction.completed', interaction: { id: 'int-dedup-3', status: 'completed' } },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      clientFactory: () => dedupClient,
      maxRetries: 0,
    });

    const res = await runAgentTurn({
      userId,
      message: 'Check R087 menu',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: provider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });

    expect(res.fallbackUsed).toBe(false);
    // Only 1 actual get_menu execution + 1 view_cart execution in traces (second get_menu served from cache)
    expect(res.toolTraces.filter((t) => t.toolName === 'get_menu')).toHaveLength(1);
    expect(res.toolTraces.filter((t) => t.toolName === 'view_cart')).toHaveLength(1);

    // Compacted menu result sent back to model must include eligibleDishes & eligibleCount, not full verbose 25-dish descriptions
    const round2Input = recordedInputs[1];
    const menuFnResult = round2Input.find((s) => s.type === 'function_result' && s.name === 'get_menu');
    expect(menuFnResult).toBeDefined();
    const parsedMenuResult = JSON.parse(menuFnResult!.result as string) as Record<string, unknown>;
    expect(parsedMenuResult.eligibleCount).toBe(5);
    expect(Array.isArray(parsedMenuResult.eligibleDishes)).toBe(true);
    expect((parsedMenuResult.eligibleDishes as unknown[]).length).toBe(5);
  });
});
