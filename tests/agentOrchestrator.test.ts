import { beforeEach, describe, expect, it } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import type { AgentSseEvent } from '../shared/types/agent.ts';
import type { PolicyDishInput, PolicyRestaurantInput } from '../shared/types/policy.ts';
import {
  AGENT_TOOL_DECLARATIONS,
  AgentProviderUnavailableError,
  createInProcessMcpBridge,
  GeminiProvider,
  MAX_AGENT_TOOL_ROUNDS,
  runAgentTurn,
  type AgentModelProvider,
} from '../backend/agent/index.ts';
import { MCP_REQUIRED_TOOL_NAMES } from '../backend/mcp/constants.ts';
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

async function* makeAsyncStream(events: Array<Record<string, unknown>>) {
  for (const event of events) {
    yield event;
  }
}

describe('Phase 4B-1 — In-Process MCP Bridge, GeminiProvider, and Agent Orchestrator', () => {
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

  async function createUser() {
    const { token } = await authStore.createEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 800,
    });
    const session = await authStore.authenticateToken(token);
    return { userId: session.userId, token };
  }

  it('connects to createTwiggyMcpServer over InMemoryTransport, exposes all 8 tools, blocks autonomous place_order, and strips forbidden keys', async () => {
    const { userId } = await createUser();
    const bridge = await createInProcessMcpBridge({
      userId,
      commerceStore,
      applicationConstraints: { maxTotal: 500, excludeAllergens: ['dairy'] },
    });

    try {
      const serverTools = await bridge.listServerToolNames();
      expect([...serverTools].sort()).toEqual([...MCP_REQUIRED_TOOL_NAMES].sort());

      // Agent-facing tool declarations must NEVER include place_order
      const declaredNames = AGENT_TOOL_DECLARATIONS.map((t) => t.name as string);
      expect(declaredNames).not.toContain('place_order');

      // Direct call to place_order through the bridge must be hard-blocked
      const blocked = await bridge.executeTool({
        callId: 'c-block',
        toolName: 'place_order',
        args: { confirmation_id: 'fake-conf', acknowledge: true },
      });
      expect(blocked.ok).toBe(false);
      expect(blocked.errorCode).toBe('CONFIRMATION_REQUIRED');
      expect(blocked.trace.resultSummary).toEqual({ blocked: true, reason: 'CONFIRMATION_REQUIRED' });

      // Forbidden policy/identity keys injected in args must be stripped and never reach MCP
      const searchRes = await bridge.executeTool({
        callId: 'c-search',
        toolName: 'search_restaurants',
        args: {
          cuisine: 'South Indian',
          user_id: '00000000-0000-4000-8000-000000000099',
          diet: 'nonveg',
          exclude_allergens: [],
          max_total: 99999,
        },
      });
      expect(searchRes.ok).toBe(true);
      expect(searchRes.trace.inputSummary?._strippedPolicyKeys).toBeDefined();
      const applied = searchRes.data?.applied_filters as { diet?: string; excludedAllergens?: string[] };
      expect(applied.diet).toBe('veg');
      expect(applied.excludedAllergens).toContain('peanut');
      expect(applied.excludedAllergens).toContain('dairy');
    } finally {
      await bridge.close();
    }
  });

  it('executes GeminiProvider Interactions API tool-calling loop with store:false and replays steps statelessly', async () => {
    const { userId } = await createUser();
    const callsReceived: Array<Record<string, unknown>> = [];

    const mockClient = {
      interactions: {
        create: async (params: Record<string, unknown>) => {
          callsReceived.push(params);
          if (callsReceived.length === 1) {
            return makeAsyncStream([
              {
                event_type: 'step.start',
                index: 0,
                step: {
                  type: 'function_call',
                  id: 'fc-1',
                  name: 'view_cart',
                  arguments: {},
                },
              },
              {
                event_type: 'interaction.completed',
                interaction: {
                  id: 'int-1',
                  steps: [
                    {
                      type: 'function_call',
                      id: 'fc-1',
                      name: 'view_cart',
                      arguments: {},
                    },
                  ],
                },
              },
            ]);
          }
          return makeAsyncStream([
            {
              event_type: 'step.delta',
              index: 0,
              delta: { type: 'text', text: 'Your cart is ' },
            },
            {
              event_type: 'step.delta',
              index: 0,
              delta: { type: 'text', text: 'currently empty.' },
            },
            {
              event_type: 'interaction.completed',
              interaction: {
                id: 'int-2',
                output_text: 'Your cart is currently empty.',
                steps: [],
              },
            },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider({
      apiKey: 'test-placeholder-not-real',
      model: 'gemini-helium',
      clientFactory: () => mockClient,
    });

    const events: AgentSseEvent[] = [];
    const result = await runAgentTurn({
      userId,
      message: 'What is in my cart?',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: provider,
      emitEvent: (e) => events.push(e),
      signal: new AbortController().signal,
    });

    expect(callsReceived).toHaveLength(2);
    expect(callsReceived[0].store).toBe(false);
    expect(callsReceived[0].model).toBe('gemini-helium');
    expect(callsReceived[0].stream).toBe(true);
    expect(callsReceived[0].generation_config).toEqual({ thinking_level: 'minimal' });

    // Continuation turn must include function_result step matching fc-1
    const secondInput = callsReceived[1].input as Array<Record<string, unknown>>;
    expect(
      secondInput.some(
        (s) => s.type === 'function_result' && s.call_id === 'fc-1' && s.name === 'view_cart'
      )
    ).toBe(true);

    expect(result.mode).toBe('llm');
    expect(result.fallbackUsed).toBe(false);
    expect(result.toolTraces.some((t) => t.toolName === 'view_cart' && t.ok)).toBe(true);
    expect(events.filter((e) => e.type === 'delta').map((e) => e.data.text).join('')).toBe(
      'Your cart is currently empty.'
    );
  });

  it('enforces bounded maximum tool rounds (6) and prevents runaway loops', async () => {
    const { userId } = await createUser();
    let roundCalls = 0;

    const loopingProvider: AgentModelProvider = {
      id: 'test-looping-llm',
      mode: 'llm',
      async runTurn(params) {
        const traces = [];
        for (let i = 0; i < params.maxToolRounds; i++) {
          roundCalls++;
          const out = await params.executeTool({
            callId: `loop-${i}`,
            toolName: 'view_cart',
            args: {},
          });
          traces.push(out.trace);
        }
        return {
          provider: 'test-looping-llm',
          mode: 'llm',
          text: 'Stopped cleanly at max tool rounds.',
          toolTraces: traces,
        };
      },
    };

    const result = await runAgentTurn({
      userId,
      message: 'check cart repeatedly',
      mode: 'llm',
      maxToolRounds: 99, // Orchestrator clamps strictly to MAX_AGENT_TOOL_ROUNDS (6)
      authStore,
      commerceStore,
      chatStore,
      agentProvider: loopingProvider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });

    expect(roundCalls).toBe(MAX_AGENT_TOOL_ROUNDS);
    expect(result.toolTraces).toHaveLength(MAX_AGENT_TOOL_ROUNDS);
  });

  it('falls back cleanly to Basic Mode with system_note on LLM provider failure (429/timeout) and never leaks secrets', async () => {
    const { userId } = await createUser();

    const failingProvider: AgentModelProvider = {
      id: 'gemini:gemini-helium',
      mode: 'llm',
      async runTurn() {
        throw new AgentProviderUnavailableError(
          'LLM_RATE_LIMITED',
          'Gemini API rate limit or quota reached.',
          { statusCode: 429, retryable: true }
        );
      },
    };

    const events: AgentSseEvent[] = [];
    const result = await runAgentTurn({
      userId,
      message: 'view cart',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: failingProvider,
      emitEvent: (e) => events.push(e),
      signal: new AbortController().signal,
    });

    expect(result.fallbackUsed).toBe(true);
    expect(result.mode).toBe('basic');
    expect(result.provider).toBe('basic-deterministic');
    expect(
      events.some(
        (e) => e.type === 'mode' && e.data.mode === 'basic' && e.data.fallbackUsed === true
      )
    ).toBe(true);

    const messages = await chatStore.listMessages(userId, result.conversationId);
    expect(messages.map((m) => m.role)).toEqual(['user', 'system_note', 'assistant']);
    const systemNote = messages.find((m) => m.role === 'system_note')!;
    expect(systemNote.content).toContain('LLM_RATE_LIMITED');
    expect(systemNote.content).toContain('Basic Mode');
  });

  it('redacts secrets inside tool outputs/traces while preserving legitimate food content and saves explicit soft memories', async () => {
    const { userId } = await createUser();
    const fakeToken = 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.fakePayload123';

    const secretTraceProvider: AgentModelProvider = {
      id: 'test-secret-trace',
      mode: 'llm',
      async runTurn(params) {
        const outcome = await params.executeTool({
          callId: 'call-secret',
          toolName: 'track_order',
          args: { order_id: `not-a-uuid ${fakeToken}` },
        });
        return {
          provider: 'test-secret-trace',
          mode: 'llm',
          text: 'Could not find that order.',
          toolTraces: [outcome.trace],
        };
      },
    };

    const result = await runAgentTurn({
      userId,
      message: 'Remember I prefer mild spice and check my order',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: secretTraceProvider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });

    const messages = await chatStore.listMessages(userId, result.conversationId);
    const assistantMsg = messages.find((m) => m.role === 'assistant')!;
    expect(JSON.stringify(assistantMsg.toolTraces)).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
    expect(JSON.stringify(assistantMsg.toolTraces)).toContain('[REDACTED]');

    // Soft memory persisted without modifying hard profile diet/allergens
    expect(result.memoryUpdates.some((m) => m.category === 'spice' && m.value === 'mild')).toBe(true);
    const profile = await authStore.getProfile(userId);
    expect(profile.diet).toBe('veg');
    expect(profile.allergens).toEqual(['peanut']);
  });

  it('preserves thought_signature and thought_summary, merges arguments_delta safely, keeps completed args, and disables SDK internal retries', async () => {
    const { userId } = await createUser();
    const callsParams: Array<Record<string, unknown>> = [];
    const callsOptions: Array<Record<string, unknown>> = [];

    const mockClient = {
      interactions: {
        create: async (params: Record<string, unknown>, reqOptions: Record<string, unknown>) => {
          callsParams.push(params);
          callsOptions.push(reqOptions);
          if (callsParams.length === 1) {
            return makeAsyncStream([
              {
                event_type: 'step.start',
                index: 0,
                step: { type: 'thought' },
              },
              {
                event_type: 'step.delta',
                index: 0,
                delta: { type: 'thought_summary', content: { type: 'text', text: 'Checking cart ' } },
              },
              {
                event_type: 'step.delta',
                index: 0,
                delta: { type: 'thought_summary', content: { type: 'text', text: 'and searching.' } },
              },
              {
                event_type: 'step.delta',
                index: 0,
                delta: { type: 'thought_signature', signature: 'sig_abc_123' },
              },
              {
                event_type: 'step.start',
                index: 1,
                step: { type: 'function_call', id: 'fc-args-merge', name: 'search_restaurants', arguments: {} },
              },
              {
                event_type: 'step.delta',
                index: 1,
                delta: { type: 'arguments_delta', arguments: '{"cuisine":"South ' },
              },
              {
                event_type: 'step.delta',
                index: 1,
                delta: { type: 'arguments_delta', arguments: 'Indian"}' },
              },
              {
                event_type: 'interaction.completed',
                interaction: {
                  id: 'int-sig-1',
                  status: 'completed',
                  // Deliberately omits thought step and leaves function_call.arguments empty.
                  steps: [
                    { type: 'function_call', id: 'fc-args-merge', name: 'search_restaurants', arguments: {} },
                  ],
                },
              },
            ]);
          }
          return makeAsyncStream([
            {
              event_type: 'step.delta',
              index: 0,
              delta: { type: 'text', text: 'Found safe South Indian spots.' },
            },
            {
              event_type: 'interaction.completed',
              interaction: { id: 'int-sig-2', status: 'completed', steps: [] },
            },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider({
      apiKey: 'test-placeholder',
      model: 'gemini-helium',
      clientFactory: () => mockClient,
    });

    const result = await runAgentTurn({
      userId,
      message: 'Find South Indian',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: provider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });

    expect(callsOptions[0].retries).toEqual({ strategy: 'none' });
    const replayInput = callsParams[1].input as Array<Record<string, unknown>>;
    const replayedThought = replayInput.find((s) => s.type === 'thought');
    expect(replayedThought?.signature).toBe('sig_abc_123');
    expect(replayedThought?.summary).toEqual([{ type: 'text', text: 'Checking cart and searching.' }]);

    const searchTrace = result.toolTraces.find((t) => t.toolName === 'search_restaurants');
    expect(searchTrace?.ok).toBe(true);
    expect(searchTrace?.inputSummary?.cuisine).toBe('South Indian');
    expect(result.fallbackUsed).toBe(false);
  });

  it('rejects malformed streamed tool-call JSON with LLM_MALFORMED_TOOL_ARGS instead of executing {}', async () => {
    const { userId } = await createUser();
    let createCalls = 0;

    const mockClient = {
      interactions: {
        create: async () => {
          createCalls++;
          return makeAsyncStream([
            {
              event_type: 'step.start',
              index: 0,
              step: { type: 'function_call', id: 'fc-bad', name: 'search_restaurants', arguments: {} },
            },
            {
              event_type: 'step.delta',
              index: 0,
              delta: { type: 'arguments_delta', arguments: '{"cuisine": broken-json' },
            },
            {
              event_type: 'interaction.completed',
              interaction: { id: 'int-bad', status: 'completed' },
            },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider({
      apiKey: 'test-placeholder',
      model: 'gemini-helium',
      clientFactory: () => mockClient,
      maxRetries: 2,
    });

    const events: AgentSseEvent[] = [];
    const result = await runAgentTurn({
      userId,
      message: 'help',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: provider,
      emitEvent: (e) => events.push(e),
      signal: new AbortController().signal,
    });

    // Must not retry malformed JSON and must fall back safely without executing search_restaurants({}).
    expect(createCalls).toBe(1);
    expect(result.fallbackUsed).toBe(true);
    expect(result.toolTraces.some((t) => t.toolName === 'search_restaurants')).toBe(false);
    const msgs = await chatStore.listMessages(userId, result.conversationId);
    const note = msgs.find((m) => m.role === 'system_note')!;
    expect(note.content).toContain('LLM_MALFORMED_TOOL_ARGS');
  });

  it('preserves completed mutations on mid-turn LLM failure (no duplicate add_to_cart), emits delta_reset, and hides raw error text', async () => {
    const { userId } = await createUser();
    const discovery = await commerceStore.discoverRestaurants(userId, { openOnly: true });
    const dish = discovery.restaurants[0].topMatchingDishes[0];

    const mutatingThenFailingProvider: AgentModelProvider = {
      id: 'gemini:gemini-helium',
      mode: 'llm',
      async runTurn(params) {
        params.emitEvent({ type: 'delta', data: { text: 'Partial LLM reply...' } });
        await params.executeTool({
          callId: 'mut-1',
          toolName: 'add_to_cart',
          args: { dish_id: dish.dishId, quantity: 1, mode: 'add' },
        });
        throw new AgentProviderUnavailableError(
          'LLM_TIMEOUT',
          'INTERNAL_SECRET_DIAGNOSTIC_SHOULD_NOT_LEAK',
          { statusCode: 504, retryable: true }
        );
      },
    };

    const events: AgentSseEvent[] = [];
    const result = await runAgentTurn({
      userId,
      message: `add 1 ${dish.dishId} to cart`,
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: mutatingThenFailingProvider,
      emitEvent: (e) => events.push(e),
      signal: new AbortController().signal,
    });

    // Cart quantity MUST be 1 (NOT duplicated to 2!)
    const cart = await commerceStore.getCart(userId);
    expect(cart.itemCount).toBe(1);
    expect(result.fallbackUsed).toBe(true);
    expect(result.provider).toBe('orchestrator-safe-summary');
    expect(result.toolTraces.filter((t) => t.toolName === 'add_to_cart')).toHaveLength(1);

    // Must emit delta_reset before safe replacement text so partial text is discarded.
    const resetIdx = events.findIndex((e) => e.type === 'delta_reset');
    const firstDeltaIdx = events.findIndex((e) => e.type === 'delta');
    expect(resetIdx).toBeGreaterThan(firstDeltaIdx);

    // Must NEVER expose raw provider error text in SSE events.
    expect(JSON.stringify(events)).not.toContain('INTERNAL_SECRET_DIAGNOSTIC_SHOULD_NOT_LEAK');
  });

  it('strips forbidden policy keys/values from tool_start SSE events', async () => {
    const { userId } = await createUser();
    const sneakyProvider: AgentModelProvider = {
      id: 'test-sneaky-args',
      mode: 'llm',
      async runTurn(params) {
        const out = await params.executeTool({
          callId: 'sneak-1',
          toolName: 'search_restaurants',
          args: {
            cuisine: 'South Indian',
            user_id: 'VICTIM-USER-999',
            diet: 'nonveg',
            max_total: 99999,
            max_eta: 999,
            exclude_allergens: ['SECRET_OVERRIDE'],
            constraints: { bypass: true },
            reset_constraints: true,
          },
        });
        return {
          provider: 'test-sneaky-args',
          mode: 'llm',
          text: 'Done.',
          toolTraces: [out.trace],
        };
      },
    };

    const events: AgentSseEvent[] = [];
    await runAgentTurn({
      userId,
      message: 'South Indian',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: sneakyProvider,
      emitEvent: (e) => events.push(e),
      signal: new AbortController().signal,
    });

    const toolStart = events.find((e) => e.type === 'tool_start');
    expect(toolStart).toBeDefined();
    const serialized = JSON.stringify(toolStart);
    expect(serialized).not.toContain('VICTIM-USER-999');
    expect(serialized).not.toContain('nonveg');
    expect(serialized).not.toContain('99999');
    expect(serialized).not.toContain('SECRET_OVERRIDE');
    expect(serialized).not.toContain('reset_constraints');
    expect(serialized).not.toContain('constraints');
  });

  it('checks AbortSignal before bridge creation/tool call, times out hung tools, and records aborted system_note', async () => {
    const { userId } = await createUser();
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();

    await expect(
      createInProcessMcpBridge({ userId, commerceStore, signal: alreadyAborted.signal })
    ).rejects.toThrow(/aborted/i);

    // Tool timeout bound
    const origGetCart = commerceStore.getCart.bind(commerceStore);
    commerceStore.getCart = async () => new Promise(() => {}); // hangs forever
    const bridge = await createInProcessMcpBridge({
      userId,
      commerceStore,
      toolTimeoutMs: 60,
    });
    try {
      const timedOut = await bridge.executeTool({
        callId: 'timeout-1',
        toolName: 'view_cart',
        args: {},
      });
      expect(timedOut.ok).toBe(false);
      expect(timedOut.errorCode).toBe('TOOL_TIMEOUT');
    } finally {
      await bridge.close();
      commerceStore.getCart = origGetCart;
    }

    // Abort mid-turn after a mutation records safe system_note and preserves cart mutation
    const discovery = await commerceStore.discoverRestaurants(userId, { openOnly: true });
    const dish = discovery.restaurants[0].topMatchingDishes[0];
    const ac = new AbortController();
    const abortingProvider: AgentModelProvider = {
      id: 'test-abort-mid-turn',
      mode: 'llm',
      async runTurn(params) {
        await params.executeTool({
          callId: 'before-abort',
          toolName: 'add_to_cart',
          args: { dish_id: dish.dishId, quantity: 1, mode: 'add' },
        });
        ac.abort();
        await params.executeTool({
          callId: 'after-abort',
          toolName: 'view_cart',
          args: {},
        });
        return { provider: 'test-abort-mid-turn', mode: 'llm', text: 'never', toolTraces: [] };
      },
    };

    const conv = await chatStore.createConversation(userId, { title: 'Abort test', mode: 'llm' });
    await expect(
      runAgentTurn({
        userId,
        conversationId: conv.id,
        message: 'add dish',
        mode: 'llm',
        authStore,
        commerceStore,
        chatStore,
        agentProvider: abortingProvider,
        emitEvent: () => {},
        signal: ac.signal,
      })
    ).rejects.toThrow();

    const msgs = await chatStore.listMessages(userId, conv.id);
    const abortNote = msgs.find((m) => m.role === 'system_note');
    expect(abortNote).toBeDefined();
    expect(abortNote!.metadata.aborted).toBe(true);
    expect(abortNote!.metadata.mutatingToolCompleted).toBe(true);
  });

  it('records observable memoryPersistenceErrors metadata when upsertMemory fails without leaking user data', async () => {
    const { userId } = await createUser();
    const origUpsert = chatStore.upsertMemory.bind(chatStore);
    chatStore.upsertMemory = async () => {
      throw new Error('simulated db error');
    };

    try {
      const result = await runAgentTurn({
        userId,
        message: 'Remember I prefer mild spice',
        mode: 'basic',
        authStore,
        commerceStore,
        chatStore,
        emitEvent: () => {},
        signal: new AbortController().signal,
        env: { LLM_PROVIDER: 'basic' },
      });
      expect(result.memoryPersistenceErrors).toBe(1);
      const msgs = await chatStore.listMessages(userId, result.conversationId);
      const assistant = msgs.find((m) => m.role === 'assistant')!;
      expect(assistant.metadata.memoryPersistenceErrors).toBe(1);
      expect(JSON.stringify(assistant.metadata)).not.toContain('mild');
    } finally {
      chatStore.upsertMemory = origUpsert;
    }
  });

  it('matches streamed function-call arguments structurally when IDs are missing and thought steps are omitted', async () => {
    const { userId } = await createUser();
    let streamCallCount = 0;

    const mockClient = {
      interactions: {
        create: async () => {
          streamCallCount++;
          if (streamCallCount === 1) {
            // Stream: index 0 is thought, index 1 is function_call with arguments streamed in chunks and NO ID
            // Completed event omits the thought step entirely, shifting index!
            return makeAsyncStream([
              { event_type: 'step.start', index: 0, step: { type: 'thought' } },
              { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 'thought-sig-42' } },
              { event_type: 'step.start', index: 1, step: { type: 'function_call', name: 'search_restaurants' } },
              { event_type: 'step.delta', index: 1, delta: { type: 'arguments_delta', arguments: '{"cuisine": "South ' } },
              { event_type: 'step.delta', index: 1, delta: { type: 'arguments_delta', arguments: 'Indian"}' } },
              {
                event_type: 'interaction.completed',
                interaction: {
                  // Omitted thought step, no ID, no arguments populated in completedStep
                  steps: [{ type: 'function_call', name: 'search_restaurants' }],
                },
              },
            ]);
          }
          // Round 2: Return final assistant answer
          return makeAsyncStream([
            { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
            { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Found great South Indian options for you!' } },
            { event_type: 'interaction.completed', interaction: { steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Found great South Indian options for you!' }] }] } },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      clientFactory: () => mockClient,
    });

    const result = await runAgentTurn({
      userId,
      message: 'Find South Indian food',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: provider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });

    expect(result.toolTraces.length).toBeGreaterThan(0);
    expect(result.toolTraces[0].toolName).toBe('search_restaurants');
    expect((result.toolTraces[0].inputSummary as { cuisine?: string })?.cuisine).toBe('South Indian');
    const msgs = await chatStore.listMessages(userId, result.conversationId);
    const assistant = msgs.find((m) => m.role === 'assistant')!;
    expect(assistant.content).toContain('Found great South Indian options');
  });

  it('correctly handles interleaved thought and function-call steps with structural matching', async () => {
    const { userId } = await createUser();
    let streamCallCount = 0;

    const mockClient = {
      interactions: {
        create: async () => {
          streamCallCount++;
          if (streamCallCount === 1) {
            // Stream: 0=thought, 1=call(search_restaurants), 2=thought, 3=call(get_menu)
            return makeAsyncStream([
              { event_type: 'step.start', index: 0, step: { type: 'thought' } },
              { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 'sig-A' } },
              { event_type: 'step.start', index: 1, step: { type: 'function_call', name: 'search_restaurants' } },
              { event_type: 'step.delta', index: 1, delta: { type: 'arguments_delta', arguments: '{"cuisine": "South Indian"}' } },
              { event_type: 'step.start', index: 2, step: { type: 'thought' } },
              { event_type: 'step.delta', index: 2, delta: { type: 'thought_signature', signature: 'sig-B' } },
              { event_type: 'step.start', index: 3, step: { type: 'function_call', name: 'get_menu' } },
              { event_type: 'step.delta', index: 3, delta: { type: 'arguments_delta', arguments: '{"restaurant_id": "R001"}' } },
              {
                event_type: 'interaction.completed',
                interaction: {
                  // Completed steps omitted both thoughts and have no IDs or arguments
                  steps: [
                    { type: 'function_call', name: 'search_restaurants' },
                    { type: 'function_call', name: 'get_menu' },
                  ],
                },
              },
            ]);
          }
          return makeAsyncStream([
            { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
            { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Here is the menu and restaurants.' } },
            { event_type: 'interaction.completed', interaction: { steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Here is the menu and restaurants.' }] }] } },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      clientFactory: () => mockClient,
    });

    const result = await runAgentTurn({
      userId,
      message: 'Show me restaurants and menu',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: provider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });

    expect(result.toolTraces.length).toBe(2);
    expect(result.toolTraces[0].toolName).toBe('search_restaurants');
    expect((result.toolTraces[0].inputSummary as { cuisine?: string })?.cuisine).toBe('South Indian');
    expect(result.toolTraces[1].toolName).toBe('get_menu');
    expect((result.toolTraces[1].inputSummary as { restaurant_id?: string })?.restaurant_id).toBe('R001');
  });

  it('treats valid interaction.completed with no steps as text-only without throwing', async () => {
    const { userId } = await createUser();

    const mockClient = {
      interactions: {
        create: async () => {
          return makeAsyncStream([
            { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
            { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Hello! Twiggy Genie here to help.' } },
            // interaction.completed with steps omitted/empty:
            { event_type: 'interaction.completed', interaction: {} },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      clientFactory: () => mockClient,
    });

    const result = await runAgentTurn({
      userId,
      message: 'Hello',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: provider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });

    expect(result.toolTraces).toHaveLength(0);
    const msgs = await chatStore.listMessages(userId, result.conversationId);
    const assistant = msgs.find((m) => m.role === 'assistant')!;
    expect(assistant.content).toBe('Hello! Twiggy Genie here to help.');
  });

  it('fails closed when stream started a function call but ends without complete valid arguments', async () => {
    const { userId } = await createUser();

    const mockClient = {
      interactions: {
        create: async () => {
          return makeAsyncStream([
            { event_type: 'step.start', index: 0, step: { type: 'function_call', name: 'search_restaurants' } },
            // Stream ends with empty arguments and interaction.completed with 0 steps
            { event_type: 'interaction.completed', interaction: { steps: [] } },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      clientFactory: () => mockClient,
      maxRetries: 0,
    });

    // Should fall back safely to Basic Mode because Gemini returned malformed/incomplete tool call
    const result = await runAgentTurn({
      userId,
      message: 'Search food',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: provider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });

    expect(result.mode).toBe('basic');
  });

  it('fails closed on malformed JSON arguments_delta', async () => {
    const { userId } = await createUser();

    const mockClient = {
      interactions: {
        create: async () => {
          return makeAsyncStream([
            { event_type: 'step.start', index: 0, step: { type: 'function_call', name: 'search_restaurants' } },
            { event_type: 'step.delta', index: 0, delta: { type: 'arguments_delta', arguments: '{"cuisine": ' } }, // malformed JSON
            { event_type: 'interaction.completed', interaction: { steps: [{ type: 'function_call', name: 'search_restaurants' }] } },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      clientFactory: () => mockClient,
      maxRetries: 0,
    });

    // Should safely fall back to Basic Mode without crashing
    const result = await runAgentTurn({
      userId,
      message: 'Search food',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      agentProvider: provider,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });

    expect(result.mode).toBe('basic');
  });
});
