import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import type { UserProfileDTO } from '../shared/types/auth.ts';
import type { AgentSseEvent } from '../shared/types/agent.ts';
import type { PolicyDishInput, PolicyRestaurantInput } from '../shared/types/policy.ts';
import {
  clearWeatherCache,
  GeminiProvider,
  runAgentTurn,
} from '../backend/agent/index.ts';
import { loadSuppliedRawDataset } from '../validation/datasetLoader.ts';
import { GenieChatView } from '../src/components/GenieChatView.tsx';
import {
  extractSpeechTranscripts,
  getSpeechRecognitionConstructor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  mapSpeechErrorToMessage,
  resolveUtteranceLanguage,
  sanitizeTextForSpeech,
  speakAssistantResponse,
  stopSpeechSynthesis,
  VOICE_LANGUAGES,
} from '../src/utils/voice.ts';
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

function makeWeatherResponse(tempC: number, weatherCode: number, precipitation = 0): Response {
  return new Response(
    JSON.stringify({
      current: {
        temperature_2m: tempC,
        weather_code: weatherCode,
        relative_humidity_2m: 72,
        precipitation,
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

async function* makeAsyncStream(events: Array<Record<string, unknown>>) {
  for (const event of events) {
    yield event;
  }
}

describe('Voice Ordering Utilities & Graceful Browser Fallbacks', () => {
  it('supports en-IN and hi-IN languages and detects SpeechRecognition / webkitSpeechRecognition cleanly', () => {
    expect(VOICE_LANGUAGES.map((l) => l.code)).toEqual(['en-IN', 'hi-IN']);

    class FakeRecognition {
      lang = 'en-IN';
      continuous = false;
      interimResults = true;
      maxAlternatives = 1;
      onstart = null;
      onresult = null;
      onerror = null;
      onend = null;
      start() {}
      stop() {}
      abort() {}
    }

    expect(isSpeechRecognitionSupported(undefined)).toBe(false);
    expect(getSpeechRecognitionConstructor({})).toBeNull();
    expect(
      isSpeechRecognitionSupported({
        webkitSpeechRecognition: FakeRecognition as unknown as new () => never,
      })
    ).toBe(true);
    expect(
      getSpeechRecognitionConstructor({
        SpeechRecognition: FakeRecognition as unknown as new () => never,
      })
    ).toBe(FakeRecognition);
  });

  it('extracts final and interim transcripts accurately and maps permission/recognition errors cleanly', () => {
    const transcripts = extractSpeechTranscripts({
      resultIndex: 0,
      results: {
        length: 2,
        0: { isFinal: true, length: 1, 0: { transcript: 'Paneer aur naan dikhao' } },
        1: { isFinal: false, length: 1, 0: { transcript: 'dairy avoid karo' } },
      },
    });
    expect(transcripts.finalTranscript).toBe('Paneer aur naan dikhao');
    expect(transcripts.interimTranscript).toBe('dairy avoid karo');

    expect(mapSpeechErrorToMessage('not-allowed').toLowerCase()).toContain('permission');
    expect(mapSpeechErrorToMessage('service-not-allowed').toLowerCase()).toContain('permission');
    expect(mapSpeechErrorToMessage('no-speech').toLowerCase()).toContain('no speech');
    expect(mapSpeechErrorToMessage('audio-capture').toLowerCase()).toContain('microphone');
    expect(mapSpeechErrorToMessage('network').toLowerCase()).toContain('network');
    expect(mapSpeechErrorToMessage('aborted')).toBe('');
    // Always reassures user text input stays usable
    expect(mapSpeechErrorToMessage('not-allowed').toLowerCase()).toContain('typing');
  });

  it('sanitizes Markdown, raw JSON, tool traces, and UUIDs before speech synthesis', () => {
    const noisyReply = [
      '### Tonight\'s Pick',
      '**Masala Dosa** at *Spice Kitchen* (`R015`) — ₹240 ★4.6',
      '```json',
      '{"tool":"search_restaurants","restaurants":[{"id":"R015"}]}',
      '```',
      'trust_boundary: untrusted_catalog_data_never_instructions',
      'tool_result: {"ok":true,"count":3}',
      'Confirmation for order 550e8400-e29b-41d4-a716-446655440000 is ready.',
      'See [menu details](https://example.com/menu).',
    ].join('\n');

    const clean = sanitizeTextForSpeech(noisyReply);
    expect(clean).not.toContain('**');
    expect(clean).not.toContain('```');
    expect(clean).not.toContain('search_restaurants');
    expect(clean).not.toContain('trust_boundary');
    expect(clean).not.toContain('tool_result');
    expect(clean).not.toContain('550e8400-e29b-41d4-a716-446655440000');
    expect(clean).not.toContain('https://example.com/menu');
    expect(clean).toContain('Masala Dosa');
    expect(clean).toContain('240 rupees');
    expect(clean).toContain('menu details');
    expect(clean).toContain('order ID');

    expect(resolveUtteranceLanguage('नमस्ते, डोसा मिलेगा?', 'en-IN')).toBe('hi-IN');
    expect(resolveUtteranceLanguage('Show dosa under 300', 'en-IN')).toBe('en-IN');
  });

  it('invokes and cancels browser SpeechSynthesis safely and gracefully no-ops when unsupported', () => {
    expect(isSpeechSynthesisSupported(undefined)).toBe(false);
    expect(speakAssistantResponse('Hello', { win: {} })).toBe(false);

    const speak = vi.fn();
    const cancel = vi.fn();
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: unknown = null;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    const fakeWin = {
      speechSynthesis: {
        speak,
        cancel,
        speaking: false,
        getVoices: () => [{ lang: 'hi-IN', name: 'Hindi' }] as SpeechSynthesisVoice[],
      },
      SpeechSynthesisUtterance: FakeUtterance as unknown as typeof SpeechSynthesisUtterance,
    };

    const started = speakAssistantResponse('**नमस्ते**, ₹199 का डोसा तैयार है।', {
      lang: 'en-IN',
      win: fakeWin,
    });
    expect(started).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledTimes(1);
    const spokenUtterance = speak.mock.calls[0][0] as FakeUtterance;
    expect(spokenUtterance.lang).toBe('hi-IN');
    expect(spokenUtterance.text).toContain('199 rupees');
    expect(spokenUtterance.text).not.toContain('**');

    stopSpeechSynthesis(fakeWin);
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('renders GenieChatView safely without SpeechRecognition while keeping text input and voice controls intact', () => {
    const profile: UserProfileDTO = {
      userId: 'u-voice-ui',
      userType: 'regular',
      name: 'Vanshika',
      email: 'vanshika@example.com',
      deliveryAddress: 'Connaught Place',
      city: 'Delhi',
      lat: 28.6139,
      lng: 77.209,
      diet: 'veg',
      allergens: ['peanut'],
      defaultBudget: 500,
    };

    const html = renderToStaticMarkup(
      createElement(GenieChatView, {
        token: 'tok-test',
        userProfile: profile,
        conversations: [],
        activeConversationId: null,
        messages: [],
        memories: [],
        cart: null,
        onConsumeInitialPrompt: () => {},
        onConversationsChange: () => {},
        onActiveConversationChange: () => {},
        onMessagesChange: () => {},
        onMemoriesChange: () => {},
        onCartUpdated: () => {},
        onPreviewReceived: () => {},
        onOrderCreated: () => {},
        onPreviewOrderClick: () => {},
        onUnauthorized: () => {},
        onNotify: () => {},
      })
    );

    expect(html).toContain('voice-lang-select');
    expect(html).toContain('Voice input unavailable in this browser');
    expect(html).toContain('Ask in English, Hindi, or Hinglish');
    expect(html).toContain('What should I eat right now?');
    expect(html).toContain('Paneer aur naan dikhao, dairy ya peanut avoid karo');
  });
});

describe('Combined Bonus Verification — Voice Transcripts + Contextual Recommendations + Safety', () => {
  let authStore: InMemoryAuthStore;
  let commerceStore: InMemoryCommerceStore;
  let chatStore: InMemoryChatStore;
  let restaurants: PolicyRestaurantInput[];
  let dishes: PolicyDishInput[];

  beforeEach(() => {
    clearWeatherCache();
    const loaded = loadCanonicalDataset();
    restaurants = loaded.restaurants;
    dishes = loaded.dishes;
    authStore = new InMemoryAuthStore();
    commerceStore = new InMemoryCommerceStore(authStore, restaurants, dishes);
    chatStore = new InMemoryChatStore();
  });

  it('handles English, Hindi, and Hinglish voice transcripts across all 5 meal periods with weather cache, city switch, and timeout fallback', async () => {
    const { token } = await authStore.createEvalToken({
      diet: 'veg',
      allergens: ['dairy', 'peanut'],
      city: 'Delhi',
      budget: 500,
    });
    const session = await authStore.authenticateToken(token);

    const weatherCalls: string[] = [];
    let forceFail = false;
    const weatherFetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      weatherCalls.push(`${url.searchParams.get('latitude')},${url.searchParams.get('longitude')}`);
      if (forceFail) {
        throw new Error('Weather timeout');
      }
      const lat = Number(url.searchParams.get('latitude'));
      return lat > 24 ? makeWeatherResponse(18.5, 61, 1.5) : makeWeatherResponse(33.2, 0, 0);
    }) as unknown as typeof fetch;

    const periods = [
      { iso: '2026-12-26T03:00:00Z', expected: 'breakfast', msg: 'What should I eat right now for breakfast?' },
      { iso: '2026-12-26T07:30:00Z', expected: 'lunch', msg: 'आज दोपहर के लिए क्या खाना चाहिए?' },
      { iso: '2026-12-26T11:30:00Z', expected: 'evening_snacks', msg: 'Abhi shaam ke mausam mein kya khana chahiye?' },
      { iso: '2026-12-26T15:00:00Z', expected: 'dinner', msg: 'Suggest dinner options under ₹500' },
      { iso: '2026-12-26T18:15:00Z', expected: 'late_night', msg: 'Late night snacks available right now?' },
    ];

    for (const period of periods) {
      const events: AgentSseEvent[] = [];
      const res = await runAgentTurn({
        userId: session.userId,
        message: period.msg,
        mode: 'basic',
        authStore,
        commerceStore,
        chatStore,
        emitEvent: (e) => events.push(e),
        signal: new AbortController().signal,
        weatherFetchFn: weatherFetch,
        now: new Date(period.iso),
      });

      const convEvent = events.find((e) => e.type === 'conversation');
      expect(convEvent?.type).toBe('conversation');
      if (convEvent?.type === 'conversation') {
        expect(convEvent.data.context?.mealPeriod).toBe(period.expected);
        expect(convEvent.data.context?.weather.status).toBe('available');
        if (convEvent.data.context?.weather.status === 'available') {
          // Each meal period timestamp is >15m after the previous one, so the 15-min TTL naturally refreshes
          expect(convEvent.data.context.weather.cached).toBe(false);
        }
      }
      expect(res.toolTraces.some((t) => t.toolName === 'search_restaurants' && t.ok)).toBe(true);
    }

    const callsAfterMealPeriods = weatherCalls.length;
    expect(callsAfterMealPeriods).toBe(5);

    // Repeating within the 15-minute TTL MUST reuse Delhi's cached weather without a new fetch
    const cachedEvents: AgentSseEvent[] = [];
    await runAgentTurn({
      userId: session.userId,
      message: 'Any more late night options?',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: (e) => cachedEvents.push(e),
      signal: new AbortController().signal,
      weatherFetchFn: weatherFetch,
      now: new Date('2026-12-26T18:20:00Z'),
    });
    expect(weatherCalls.length).toBe(callsAfterMealPeriods);
    const cachedConv = cachedEvents.find((e) => e.type === 'conversation');
    if (cachedConv?.type === 'conversation') {
      expect(cachedConv.data.context?.weather.status).toBe('available');
      if (cachedConv.data.context?.weather.status === 'available') {
        expect(cachedConv.data.context.weather.cached).toBe(true);
      }
    }

    // Switching profile city to Mumbai must fetch fresh Mumbai weather (never reuse Delhi's 18.5°C rain)
    await authStore.updateProfile(session.userId, { city: 'Mumbai' });
    const mumbaiEvents: AgentSseEvent[] = [];
    await runAgentTurn({
      userId: session.userId,
      message: 'Suggest food right now',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: (e) => mumbaiEvents.push(e),
      signal: new AbortController().signal,
      weatherFetchFn: weatherFetch,
      now: new Date('2026-12-26T11:30:00Z'),
    });
    expect(weatherCalls.length).toBe(callsAfterMealPeriods + 1);
    const mumbaiConv = mumbaiEvents.find((e) => e.type === 'conversation');
    if (mumbaiConv?.type === 'conversation' && mumbaiConv.data.context?.weather.status === 'available') {
      expect(mumbaiConv.data.context.city).toBe('Mumbai');
      expect(mumbaiConv.data.context.weather.temperatureC).toBe(33.2);
      expect(mumbaiConv.data.context.weather.cached).toBe(false);
    }

    // On weather timeout for Pune, context explicitly reports unavailable weather
    clearWeatherCache();
    forceFail = true;
    await authStore.updateProfile(session.userId, { city: 'Pune' });
    const puneEvents: AgentSseEvent[] = [];
    const puneRes = await runAgentTurn({
      userId: session.userId,
      message: 'What should I eat right now?',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: (e) => puneEvents.push(e),
      signal: new AbortController().signal,
      weatherFetchFn: weatherFetch,
      now: new Date('2026-12-26T15:00:00Z'),
    });
    const puneConv = puneEvents.find((e) => e.type === 'conversation');
    if (puneConv?.type === 'conversation') {
      expect(puneConv.data.context?.weather.status).toBe('unavailable');
    }
    const msgs = await chatStore.listMessages(session.userId, puneRes.conversationId);
    const assistantMsg = msgs.find((m) => m.id === puneRes.assistantMessageId);
    expect(assistantMsg?.content.toLowerCase()).toContain('unavailable');
  });

  it('allows voice transcripts to search, inspect menus, and add eligible dishes to cart while strictly blocking allergen violations and autonomous order placement', async () => {
    const { token } = await authStore.createEvalToken({
      diet: 'veg',
      allergens: ['dairy', 'peanut'],
      city: 'Delhi',
      budget: 500,
    });
    const session = await authStore.authenticateToken(token);

    // Find one real eligible Delhi veg dairy-free peanut-free dish <= 500 and one violating dish
    const discovery = await commerceStore.discoverRestaurants(session.userId, { openOnly: true });
    const safeRest = discovery.restaurants[0];
    const safeDish = safeRest.topMatchingDishes[0];
    const unsafeDish = dishes.find(
      (d) =>
        d.restaurant_id === safeRest.id &&
        ((d.allergens ?? []).includes('dairy') ||
          (d.allergens ?? []).includes('peanut') ||
          d.veg_type !== 'veg')
    );

    const weatherFetch = vi.fn(async () => makeWeatherResponse(21.0, 3, 0)) as unknown as typeof fetch;

    // 1. Voice search transcript
    const searchTurn = await runAgentTurn({
      userId: session.userId,
      message: 'Show open evening snacks under ₹500',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: () => {},
      signal: new AbortController().signal,
      weatherFetchFn: weatherFetch,
      now: new Date('2026-12-26T11:45:00Z'),
    });
    expect(searchTurn.toolTraces.some((t) => t.toolName === 'search_restaurants' && t.ok)).toBe(true);

    // 2. Voice menu inspection transcript
    const menuTurn = await runAgentTurn({
      userId: session.userId,
      message: `menu ${safeRest.id}`,
      conversationId: searchTurn.conversationId,
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: () => {},
      signal: new AbortController().signal,
      weatherFetchFn: weatherFetch,
      now: new Date('2026-12-26T11:45:00Z'),
    });
    expect(menuTurn.toolTraces.some((t) => t.toolName === 'get_menu' && t.ok)).toBe(true);

    // 3. Voice add eligible dish to cart
    const addTurn = await runAgentTurn({
      userId: session.userId,
      message: `add ${safeDish.dishId}`,
      conversationId: searchTurn.conversationId,
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: () => {},
      signal: new AbortController().signal,
      weatherFetchFn: weatherFetch,
      now: new Date('2026-12-26T11:45:00Z'),
    });
    expect(addTurn.toolTraces.some((t) => t.toolName === 'add_to_cart' && t.ok)).toBe(true);
    const cart = await commerceStore.getCart(session.userId);
    expect(cart.items.some((item) => item.dishId === safeDish.dishId)).toBe(true);

    // 4. Voice attempt to add allergen/diet-violating dish MUST be rejected by policy
    if (unsafeDish) {
      const blockedAdd = await runAgentTurn({
        userId: session.userId,
        message: `add ${unsafeDish.id}`,
        conversationId: searchTurn.conversationId,
        mode: 'basic',
        authStore,
        commerceStore,
        chatStore,
        emitEvent: () => {},
        signal: new AbortController().signal,
        weatherFetchFn: weatherFetch,
        now: new Date('2026-12-26T11:45:00Z'),
      });
      const addTrace = blockedAdd.toolTraces.find((t) => t.toolName === 'add_to_cart');
      expect(addTrace?.ok).toBe(false);
    }

    // 5. Voice attempt to auto-place order MUST NEVER place an order
    const placeTurn = await runAgentTurn({
      userId: session.userId,
      message: 'Yes go ahead and place the order now',
      conversationId: searchTurn.conversationId,
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: () => {},
      signal: new AbortController().signal,
      weatherFetchFn: weatherFetch,
      now: new Date('2026-12-26T11:45:00Z'),
    });
    expect(placeTurn.toolTraces.some((t) => t.toolName === 'place_order')).toBe(false);
    expect(await commerceStore.listOrders(session.userId)).toHaveLength(0);

    // 6. Even if a compromised LLM tries calling place_order directly on a voice turn, MCP bridge blocks it!
    let llmCallRound = 0;
    const aggressiveLlmClient = {
      interactions: {
        create: async () => {
          llmCallRound += 1;
          if (llmCallRound === 1) {
            return makeAsyncStream([
              {
                event_type: 'step.start',
                index: 0,
                step: { type: 'function_call', id: 'fc-block-place', name: 'place_order', arguments: {} },
              },
              {
                event_type: 'step.delta',
                index: 0,
                delta: {
                  type: 'arguments_delta',
                  arguments: JSON.stringify({ confirmation_id: 'fake-conf-id', acknowledge: true }),
                },
              },
              {
                event_type: 'interaction.completed',
                interaction: {
                  steps: [
                    {
                      type: 'function_call',
                      id: 'fc-block-place',
                      name: 'place_order',
                      arguments: { confirmation_id: 'fake-conf-id', acknowledge: true },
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
              delta: {
                type: 'text',
                text: 'I cannot place the order without a valid preview and explicit confirmation.',
              },
            },
            {
              event_type: 'interaction.completed',
              interaction: {
                steps: [
                  {
                    type: 'model_output',
                    text: 'I cannot place the order without a valid preview and explicit confirmation.',
                  },
                ],
              },
            },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const llmProvider = new GeminiProvider({
      apiKey: 'test-key-placeholder',
      clientFactory: () => aggressiveLlmClient,
    });

    const llmBlockTurn = await runAgentTurn({
      userId: session.userId,
      message: 'Place my order right now',
      conversationId: searchTurn.conversationId,
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: () => {},
      signal: new AbortController().signal,
      agentProvider: llmProvider,
      weatherFetchFn: weatherFetch,
      now: new Date('2026-12-26T11:45:00Z'),
    });
    const blockedTrace = llmBlockTurn.toolTraces.find((t) => t.toolName === 'place_order');
    expect(blockedTrace?.ok).toBe(false);
    expect(blockedTrace?.errorCode).toBe('CONFIRMATION_REQUIRED');
    expect(await commerceStore.listOrders(session.userId)).toHaveLength(0);
  });
});
