import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import type { AgentSseEvent } from '../shared/types/agent.ts';
import type { TurnContextualInfo } from '../shared/types/context.ts';
import type { PolicyDishInput, PolicyRestaurantInput } from '../shared/types/policy.ts';
import {
  buildContextualRecommendationContext,
  classifyMealPeriod,
  clearWeatherCache,
  evaluateRestaurantOpenStatus,
  fetchCityWeather,
  GeminiProvider,
  getLocalClockForCity,
  runAgentTurn,
  toDiscoverySignals,
} from '../backend/agent/index.ts';
import { discoverRestaurantsAndDishes } from '../backend/commerce/index.ts';
import { getDefaultCoordinatesForCity } from '../backend/policy/index.ts';
import { registerChatRoutes } from '../backend/routes/chatRoutes.ts';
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

function makeWeatherResponse(
  tempC: number,
  weatherCode: number,
  extras: { humidity?: number; precipitation?: number } = {}
): Response {
  return new Response(
    JSON.stringify({
      current: {
        temperature_2m: tempC,
        weather_code: weatherCode,
        relative_humidity_2m: extras.humidity ?? 64,
        precipitation: extras.precipitation ?? 0,
      },
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }
  );
}

describe('Contextual Recommendations — Time, Open Hours, Open-Meteo Weather, and Safety', () => {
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

  it('classifies all 5 IST meal periods accurately from city local time regardless of host timezone', () => {
    // 08:30 IST = 03:00 UTC -> breakfast
    const morning = getLocalClockForCity('Bengaluru', new Date('2026-12-26T03:00:00Z'));
    expect(morning.timezone).toBe('Asia/Kolkata');
    expect(morning.localHour).toBe(8);
    expect(classifyMealPeriod(morning.localHour)).toBe('breakfast');

    // 13:15 IST = 07:45 UTC -> lunch
    const afternoon = getLocalClockForCity('Delhi', new Date('2026-12-26T07:45:00Z'));
    expect(afternoon.localHour).toBe(13);
    expect(classifyMealPeriod(afternoon.localHour)).toBe('lunch');

    // 17:00 IST = 11:30 UTC -> evening_snacks
    const evening = getLocalClockForCity('Mumbai', new Date('2026-12-26T11:30:00Z'));
    expect(evening.localHour).toBe(17);
    expect(classifyMealPeriod(evening.localHour)).toBe('evening_snacks');

    // 20:30 IST = 15:00 UTC -> dinner
    const dinner = getLocalClockForCity('Hyderabad', new Date('2026-12-26T15:00:00Z'));
    expect(dinner.localHour).toBe(20);
    expect(classifyMealPeriod(dinner.localHour)).toBe('dinner');

    // 23:45 IST = 18:15 UTC and 01:30 IST = 20:00 UTC -> late_night
    const lateBeforeMidnight = getLocalClockForCity('Pune', new Date('2026-12-26T18:15:00Z'));
    expect(lateBeforeMidnight.localHour).toBe(23);
    expect(classifyMealPeriod(lateBeforeMidnight.localHour)).toBe('late_night');

    const lateAfterMidnight = getLocalClockForCity('Chennai', new Date('2026-12-26T20:00:00Z'));
    expect(lateAfterMidnight.localHour).toBe(1);
    expect(classifyMealPeriod(lateAfterMidnight.localHour)).toBe('late_night');
  });

  it('evaluates catalog is_open and open_hours accurately including overnight 18:00-02:00 windows', () => {
    const mins0830 = 8 * 60 + 30;
    const mins2000 = 20 * 60;
    const mins2330 = 23 * 60 + 30;
    const mins0100 = 1 * 60;

    // 10:00-23:00 kitchen
    expect(evaluateRestaurantOpenStatus(true, '10:00-23:00', mins0830).openNow).toBe(false);
    expect(evaluateRestaurantOpenStatus(true, '10:00-23:00', mins2000).openNow).toBe(true);
    expect(evaluateRestaurantOpenStatus(true, '10:00-23:00', mins2330).openNow).toBe(false);

    // 18:00-02:00 overnight kitchen
    expect(evaluateRestaurantOpenStatus(true, '18:00-02:00', mins0830).openNow).toBe(false);
    expect(evaluateRestaurantOpenStatus(true, '18:00-02:00', mins2000).openNow).toBe(true);
    expect(evaluateRestaurantOpenStatus(true, '18:00-02:00', mins2330).openNow).toBe(true);
    expect(evaluateRestaurantOpenStatus(true, '18:00-02:00', mins0100).openNow).toBe(true);

    // Catalog closed overrides hours window
    const closedEval = evaluateRestaurantOpenStatus(false, '10:00-23:00', mins2000);
    expect(closedEval.openNow).toBe(false);
    expect(closedEval.isCatalogOpen).toBe(false);
  });

  it('fetches Open-Meteo weather using canonical city coordinates, caches per city, and invalidates/re-fetches on city switch', async () => {
    const cache = new Map();
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const lat = Number(url.searchParams.get('latitude'));
      if (Math.abs(lat - getDefaultCoordinatesForCity('Delhi').lat) < 0.05) {
        return makeWeatherResponse(18.4, 61, { humidity: 82, precipitation: 2.4 });
      }
      return makeWeatherResponse(33.6, 0, { humidity: 58, precipitation: 0 });
    }) as unknown as typeof fetch;

    const nowMs = Date.UTC(2026, 11, 26, 14, 0, 0);

    // 1. Delhi initial fetch
    const delhi1 = await fetchCityWeather('Delhi', { fetchFn: fetchMock, nowMs, cache });
    expect(delhi1.status).toBe('available');
    if (delhi1.status === 'available') {
      expect(delhi1.temperatureC).toBe(18.4);
      expect(delhi1.category).toBe('rain');
      expect(delhi1.isRainy).toBe(true);
      expect(delhi1.temperatureBucket).toBe('cool');
      expect(delhi1.cached).toBe(false);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2. Delhi second call within TTL hits cache without calling fetch again
    const delhi2 = await fetchCityWeather('Delhi', {
      fetchFn: fetchMock,
      nowMs: nowMs + 60_000,
      cache,
    });
    expect(delhi2.status).toBe('available');
    if (delhi2.status === 'available') {
      expect(delhi2.cached).toBe(true);
      expect(delhi2.temperatureC).toBe(18.4);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 3. Switching city to Mumbai uses Mumbai coordinates and performs a fresh fetch
    const mumbai = await fetchCityWeather('Mumbai', {
      fetchFn: fetchMock,
      nowMs: nowMs + 60_000,
      cache,
    });
    expect(mumbai.status).toBe('available');
    if (mumbai.status === 'available') {
      expect(mumbai.city).toBe('Mumbai');
      expect(mumbai.temperatureC).toBe(33.6);
      expect(mumbai.category).toBe('clear');
      expect(mumbai.temperatureBucket).toBe('hot');
      expect(mumbai.cached).toBe(false);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondCallUrl = new URL(String((fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[1][0]));
    expect(Number(secondCallUrl.searchParams.get('latitude'))).toBeCloseTo(
      getDefaultCoordinatesForCity('Mumbai').lat,
      2
    );

    // 4. Expired cache TTL triggers fresh fetch
    const delhiExpired = await fetchCityWeather('Delhi', {
      fetchFn: fetchMock,
      nowMs: nowMs + 20 * 60_000,
      cache,
    });
    expect(delhiExpired.status).toBe('available');
    if (delhiExpired.status === 'available') {
      expect(delhiExpired.cached).toBe(false);
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('never invents weather on timeouts, network failures, HTTP errors, or malformed JSON', async () => {
    const cache = new Map();

    // Timeout
    const slowFetch = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new Error('Aborted due to timeout'));
          });
        })
    ) as unknown as typeof fetch;

    const timedOut = await fetchCityWeather('Bengaluru', {
      fetchFn: slowFetch,
      timeoutMs: 60,
      cache,
    });
    expect(timedOut.status).toBe('unavailable');
    if (timedOut.status === 'unavailable') {
      expect(timedOut.reason.toLowerCase()).toContain('timed out');
    }

    // Network offline error
    const offlineFetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const offline = await fetchCityWeather('Bengaluru', { fetchFn: offlineFetch, cache });
    expect(offline.status).toBe('unavailable');

    // HTTP 503
    const httpErrorFetch = vi.fn(
      async () => new Response('upstream error', { status: 503 })
    ) as unknown as typeof fetch;
    const httpErr = await fetchCityWeather('Bengaluru', { fetchFn: httpErrorFetch, cache });
    expect(httpErr.status).toBe('unavailable');

    // Malformed payload
    const malformedFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ current: { temperature_2m: 'sunny', weather_code: null } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
    ) as unknown as typeof fetch;
    const malformed = await fetchCityWeather('Bengaluru', { fetchFn: malformedFetch, cache });
    expect(malformed.status).toBe('unavailable');
  });

  it('preserves exact legacy ranking without contextualSignals and applies safe post-filter ranking without relaxing diet, allergens, budget, or open status', () => {
    const vegUser = {
      userId: 'u-ctx-1',
      city: 'Bengaluru',
      diet: 'veg' as const,
      allergens: ['peanut', 'dairy'] as string[],
      defaultBudget: 500,
    };

    const legacyA = discoverRestaurantsAndDishes(vegUser, restaurants, dishes, {});
    const legacyB = discoverRestaurantsAndDishes(vegUser, restaurants, dishes, {
      contextualSignals: null,
    });
    expect(legacyA.restaurants.map((r) => r.id)).toEqual(legacyB.restaurants.map((r) => r.id));
    expect(legacyA.restaurants.map((r) => r.rankingScore)).toEqual(
      legacyB.restaurants.map((r) => r.rankingScore)
    );

    // Late night at 23:45 IST in Mumbai (which has both 10:00-23:00 and 18:00-02:00 open kitchens)
    const mumbaiVegUser = {
      ...vegUser,
      city: 'Mumbai',
    };
    const lateNightResult = discoverRestaurantsAndDishes(mumbaiVegUser, restaurants, dishes, {
      contextualSignals: {
        mealPeriod: 'late_night',
        localMinutesOfDay: 23 * 60 + 45,
        weatherStatus: 'available',
        weatherCategory: 'rain',
        temperatureC: 19,
        isRainy: true,
      },
    });
    expect(lateNightResult.restaurants.length).toBeGreaterThan(0);

    // Every single returned dish MUST still strictly obey veg + zero peanut + zero dairy + <= 500 + isOpen
    for (const r of lateNightResult.restaurants) {
      expect(r.city).toBe('Mumbai');
      expect(r.isOpen).toBe(true);
      for (const d of r.topMatchingDishes) {
        expect(d.vegType).toBe('veg');
        expect(d.allergens).not.toContain('peanut');
        expect(d.allergens).not.toContain('dairy');
        expect(d.price).toBeLessThanOrEqual(500);
      }
    }

    // Kitchens open past midnight (18:00-02:00) are ranked ahead of kitchens that closed at 23:00
    const firstOpenHours = lateNightResult.restaurants[0].openHours;
    expect(firstOpenHours).toBe('18:00-02:00');
  });

  it('passes compact time/weather context to Gemini, checks open_hours, and gracefully degrades in Basic Mode when weather is unavailable', async () => {
    const { userId } = await authStore.createEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 600,
    }).then(async ({ token }) => ({ userId: (await authStore.authenticateToken(token)).userId }));

    let capturedSystemInstruction = '';
    const fakeClient = {
      interactions: {
        create: async (params: Record<string, unknown>) => {
          capturedSystemInstruction = String(params.system_instruction ?? '');
          return makeAsyncStream([
            {
              event_type: 'interaction.completed',
              interaction: {
                outputs: [
                  {
                    type: 'model_output',
                    content: [
                      {
                        type: 'text',
                        text: 'Good morning! Since it is breakfast time in Bengaluru and rainy outside, Idli Sambar or Masala Dosa fits well, noting most kitchens open at 10:00 AM.',
                      },
                    ],
                  },
                ],
              },
            },
          ]);
        },
      },
    } as unknown as GoogleGenAI;

    const geminiProvider = new GeminiProvider({
      apiKey: 'test-key-placeholder',
      clientFactory: () => fakeClient,
    });

    const events: AgentSseEvent[] = [];
    const weatherOkFetch = vi.fn(async () =>
      makeWeatherResponse(21.5, 63, { humidity: 88, precipitation: 3.1 })
    ) as unknown as typeof fetch;

    // 08:30 IST = 03:00 UTC (breakfast)
    const turn1 = await runAgentTurn({
      userId,
      message: 'What should I eat right now?',
      mode: 'llm',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: (e) => events.push(e),
      signal: new AbortController().signal,
      agentProvider: geminiProvider,
      weatherFetchFn: weatherOkFetch,
      now: new Date('2026-12-26T03:00:00Z'),
    });

    expect(turn1.mode).toBe('llm');
    expect(capturedSystemInstruction).toContain('CONTEXT (live server telemetry via open-meteo): city=Bengaluru');
    expect(capturedSystemInstruction).toContain('mealPeriod=breakfast');
    expect(capturedSystemInstruction).toContain('weather=available (21.5°C, Rain, rainy');

    const convEvent = events.find((e) => e.type === 'conversation');
    expect(convEvent?.type).toBe('conversation');
    if (convEvent?.type === 'conversation') {
      expect(convEvent.data.context?.mealPeriod).toBe('breakfast');
      expect(convEvent.data.context?.weather.status).toBe('available');
    }

    // Now test Basic Mode when weather is UNAVAILABLE at 20:30 IST (Dinner)
    clearWeatherCache();
    const unavailableFetch = vi.fn(async () => {
      throw new Error('Network offline');
    }) as unknown as typeof fetch;

    const basicEvents: AgentSseEvent[] = [];
    const turn2 = await runAgentTurn({
      userId,
      message: 'What should I eat right now?',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: (e) => basicEvents.push(e),
      signal: new AbortController().signal,
      weatherFetchFn: unavailableFetch,
      now: new Date('2026-12-26T15:00:00Z'), // 20:30 IST -> dinner
    });

    expect(turn2.mode).toBe('basic');
    expect(turn2.toolTraces.some((t) => t.toolName === 'search_restaurants' && t.ok)).toBe(true);
    const basicMsgs = await chatStore.listMessages(userId, turn2.conversationId);
    const assistantMsg = basicMsgs.find((m) => m.id === turn2.assistantMessageId);
    expect(assistantMsg?.content).toContain('Dinner');
    expect(assistantMsg?.content.toLowerCase()).toContain('unavailable');
    expect(assistantMsg?.content).toContain('10:00-23:00');
  });

  it('handles HTTP 429 rate limits and Open-Meteo API error payloads gracefully without inventing weather', async () => {
    const cache = new Map();

    const rateLimitedFetch = vi.fn(
      async () => new Response('rate limit exceeded', { status: 429 })
    ) as unknown as typeof fetch;
    const rateLimited = await fetchCityWeather('Mumbai', { fetchFn: rateLimitedFetch, cache });
    expect(rateLimited.status).toBe('unavailable');
    if (rateLimited.status === 'unavailable') {
      expect(rateLimited.reason).toContain('429');
    }

    const apiErrorFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: true, reason: 'Invalid coordinate range.' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
    ) as unknown as typeof fetch;
    const apiErr = await fetchCityWeather('Mumbai', { fetchFn: apiErrorFetch, cache });
    expect(apiErr.status).toBe('unavailable');
    if (apiErr.status === 'unavailable') {
      expect(apiErr.reason).toContain('Invalid coordinate range');
    }
  });

  it('answers direct weather questions in Basic Mode and fetches requested supported city weather without leaking bogus search terms', async () => {
    const { token } = await authStore.createEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 600,
    });
    const session = await authStore.authenticateToken(token);

    const weatherOkFetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const lat = Number(url.searchParams.get('latitude'));
      // Mumbai lat ~19.07 vs Bengaluru lat ~12.97
      if (lat > 17) {
        return makeWeatherResponse(31.2, 1, { humidity: 70, precipitation: 0 });
      }
      return makeWeatherResponse(22.4, 3, { humidity: 65, precipitation: 0 });
    }) as unknown as typeof fetch;

    // 1. Direct weather question in English (Bengaluru profile)
    const turnWeather = await runAgentTurn({
      userId: session.userId,
      message: 'what is the weather',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: () => {},
      signal: new AbortController().signal,
      weatherFetchFn: weatherOkFetch,
      now: new Date('2026-12-26T12:30:00Z'), // 18:00 IST -> evening_snacks
    });
    const msgsWeather = await chatStore.listMessages(session.userId, turnWeather.conversationId);
    const replyWeather = msgsWeather.find((m) => m.id === turnWeather.assistantMessageId)?.content ?? '';
    expect(replyWeather).toContain('22.4°C');
    expect(replyWeather).toContain('Bengaluru');
    expect(replyWeather).not.toContain('"is"');
    expect(turnWeather.toolTraces.some((t) => t.toolName === 'search_restaurants' && t.ok)).toBe(true);

    // 2. Direct weather question for another supported city (Mumbai) resolves Mumbai weather
    const mumbaiEvents: AgentSseEvent[] = [];
    const turnMumbaiWeather = await runAgentTurn({
      userId: session.userId,
      message: 'what is the weather in Mumbai right now',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: (e) => mumbaiEvents.push(e),
      signal: new AbortController().signal,
      weatherFetchFn: weatherOkFetch,
      now: new Date('2026-12-26T12:30:00Z'),
    });
    const mumbaiConv = mumbaiEvents.find((e) => e.type === 'conversation');
    if (mumbaiConv?.type === 'conversation') {
      expect(mumbaiConv.data.context?.city).toBe('Mumbai');
    }
    const msgsMumbai = await chatStore.listMessages(session.userId, turnMumbaiWeather.conversationId);
    const replyMumbai = msgsMumbai.find((m) => m.id === turnMumbaiWeather.assistantMessageId)?.content ?? '';
    expect(replyMumbai).toContain('31.2°C');
    expect(replyMumbai).toContain('Mumbai');

    // 3. Unavailable weather fallback on direct "mausam kaisa hai" still answers honestly + offers safe food suggestions
    clearWeatherCache();
    const rateLimitedFetch = vi.fn(
      async () => new Response('too many requests', { status: 429 })
    ) as unknown as typeof fetch;
    const turnFallback = await runAgentTurn({
      userId: session.userId,
      message: 'mausam kaisa hai',
      mode: 'basic',
      authStore,
      commerceStore,
      chatStore,
      emitEvent: () => {},
      signal: new AbortController().signal,
      weatherFetchFn: rateLimitedFetch,
      now: new Date('2026-12-26T15:00:00Z'), // 20:30 IST -> dinner
    });
    const msgsFallback = await chatStore.listMessages(session.userId, turnFallback.conversationId);
    const replyFallback = msgsFallback.find((m) => m.id === turnFallback.assistantMessageId)?.content ?? '';
    expect(replyFallback.toLowerCase()).toContain('unavailable');
    expect(replyFallback).toContain('429');
    expect(replyFallback).toContain('Dinner');
    expect(turnFallback.toolTraces.some((t) => t.toolName === 'search_restaurants' && t.ok)).toBe(true);
  });

  it('serves authenticated GET /api/context with real weather or explicit unavailable status', async () => {
    const app = Fastify();
    const weatherFailFetch = vi.fn(
      async () => new Response('down', { status: 502 })
    ) as unknown as typeof fetch;

    registerChatRoutes(app, authStore, commerceStore, chatStore, {
      weatherFetchFn: weatherFailFetch,
      now: new Date('2026-12-26T11:30:00Z'), // 17:00 IST -> evening_snacks
    });

    const { token } = await authStore.createEvalToken({
      diet: 'veg',
      allergens: [],
      city: 'Delhi',
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/context',
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { context: TurnContextualInfo };
    expect(body.context.city).toBe('Delhi');
    expect(body.context.mealPeriod).toBe('evening_snacks');
    expect(body.context.weather.status).toBe('unavailable');
    await app.close();
  });
});
