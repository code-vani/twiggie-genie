import type { SupportedCity } from '../../shared/types/auth.ts';
import type {
  CityWeatherContext,
  ContextualDiscoverySignals,
  MealPeriod,
  TemperatureBucket,
  TurnContextualInfo,
  WeatherCategory,
} from '../../shared/types/context.ts';
import {
  getDefaultCoordinatesForCity,
  resolveSupportedCity,
} from '../policy/index.ts';

export const OPEN_METEO_FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
export const DEFAULT_WEATHER_CACHE_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_WEATHER_RATE_LIMIT_COOLDOWN_MS = 60 * 1000;
export const DEFAULT_WEATHER_TIMEOUT_MS = 4000;
export const DEFAULT_INDIA_TIMEZONE = 'Asia/Kolkata' as const;

const MEAL_PERIOD_LABELS: Readonly<Record<MealPeriod, { label: string; guidance: string }>> = {
  breakfast: {
    label: 'Breakfast',
    guidance: 'Morning tiffin & lighter staples (idli, dosa, upma, vada, paratha, sprouts/khichdi)',
  },
  lunch: {
    label: 'Lunch',
    guidance: 'Hearty midday meals, thalis, biryanis, curries, rice & balanced bowls',
  },
  evening_snacks: {
    label: 'Evening Snacks',
    guidance: 'Evening street bites, chaat, rolls, crispy snacks & light sweets',
  },
  dinner: {
    label: 'Dinner',
    guidance: 'Full dinner curries, biryani, Chinese mains, dosa & warm comfort platters',
  },
  late_night: {
    label: 'Late Night',
    guidance: 'Late-night rolls, biryani, noodles/fried rice & desserts from late-hours kitchens',
  },
};

export interface LocalCityClock {
  city: SupportedCity;
  timezone: 'Asia/Kolkata';
  localTimeIso: string;
  localTimeDisplay: string;
  localHour: number;
  localMinute: number;
  localMinutesOfDay: number;
}

export interface OpenHoursEvaluation {
  isCatalogOpen: boolean;
  withinOpenHours: boolean | null;
  openNow: boolean;
  reason: string;
}

export interface WeatherCacheEntry {
  weather: Extract<CityWeatherContext, { status: 'available' }>;
  expiresAtMs: number;
}

export interface WeatherCooldownEntry {
  reason: string;
  cooldownUntilMs: number;
  upstreamHttpStatus: number | null;
}

export type WeatherCacheStatus = 'hit' | 'miss' | 'deduped' | 'cooldown' | 'bypass';

export type WeatherErrorCategory =
  | 'none'
  | 'rate_limited'
  | 'http_error'
  | 'timeout'
  | 'network_error'
  | 'invalid_json'
  | 'api_error'
  | 'invalid_payload'
  | 'aborted';

export interface WeatherDiagnosticLog {
  event: 'weather_fetch';
  provider: 'open-meteo';
  requestedCity: SupportedCity;
  upstreamHttpStatus: number | null;
  durationMs: number;
  cacheStatus: WeatherCacheStatus;
  errorCategory: WeatherErrorCategory;
}

export type UserReportedWeatherCue = 'rain_or_cool' | 'hot';

export function extractUserReportedWeatherCue(message: string): UserReportedWeatherCue | null {
  if (
    /\b(?:it(?:'s|\s+is)?\s+(?:raining|rainy|pouring|drizzling|chilly|cold|freezing|cool)|raining|baarish|barish|thand|thanda)\b/i.test(
      message
    ) ||
    /बारिश|ठंड/.test(message)
  ) {
    return 'rain_or_cool';
  }
  if (
    /\b(?:it(?:'s|\s+is)?\s+(?:hot|humid|warm|sunny|scorching)|garmi|garam\s+mausam|summer\s+heat)\b/i.test(
      message
    ) ||
    /गर्मी|धूप/.test(message)
  ) {
    return 'hot';
  }
  return null;
}

export interface FetchCityWeatherOptions {
  lat?: number | null;
  lng?: number | null;
  fetchFn?: typeof fetch;
  nowMs?: number;
  ttlMs?: number;
  cooldownMs?: number;
  timeoutMs?: number;
  cache?: Map<string, WeatherCacheEntry>;
  signal?: AbortSignal;
  bypassCache?: boolean;
  logger?: (entry: WeatherDiagnosticLog) => void;
}

export interface BuildContextualInfoOptions {
  city: string;
  lat?: number | null;
  lng?: number | null;
  now?: Date;
  fetchFn?: typeof fetch;
  ttlMs?: number;
  cooldownMs?: number;
  timeoutMs?: number;
  cache?: Map<string, WeatherCacheEntry>;
  signal?: AbortSignal;
  bypassCache?: boolean;
  logger?: (entry: WeatherDiagnosticLog) => void;
}

const defaultWeatherCache = new Map<string, WeatherCacheEntry>();
const cooldownByCache = new WeakMap<
  Map<string, WeatherCacheEntry>,
  Map<string, WeatherCooldownEntry>
>();
const inFlightByCache = new WeakMap<
  Map<string, WeatherCacheEntry>,
  Map<string, Promise<CityWeatherContext>>
>();

function getCooldownMap(
  cache: Map<string, WeatherCacheEntry>
): Map<string, WeatherCooldownEntry> {
  let map = cooldownByCache.get(cache);
  if (!map) {
    map = new Map<string, WeatherCooldownEntry>();
    cooldownByCache.set(cache, map);
  }
  return map;
}

function getInFlightMap(
  cache: Map<string, WeatherCacheEntry>
): Map<string, Promise<CityWeatherContext>> {
  let map = inFlightByCache.get(cache);
  if (!map) {
    map = new Map<string, Promise<CityWeatherContext>>();
    inFlightByCache.set(cache, map);
  }
  return map;
}

function defaultWeatherLogger(entry: WeatherDiagnosticLog): void {
  if (entry.errorCategory === 'none') {
    if (entry.cacheStatus === 'miss' || entry.cacheStatus === 'bypass') {
      console.info(`[weather] ${JSON.stringify(entry)}`);
    }
    return;
  }
  console.warn(`[weather] ${JSON.stringify(entry)}`);
}

function emitWeatherDiagnostic(
  logger: ((entry: WeatherDiagnosticLog) => void) | undefined,
  entry: WeatherDiagnosticLog
): void {
  try {
    (logger ?? defaultWeatherLogger)(entry);
  } catch {
    // Diagnostics must never fail a user request.
  }
}

export function clearWeatherCache(): void {
  defaultWeatherCache.clear();
  cooldownByCache.delete(defaultWeatherCache);
  inFlightByCache.delete(defaultWeatherCache);
}

export function resolveCityTimezone(city: string): 'Asia/Kolkata' {
  // All supported delivery cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune) share IST.
  resolveSupportedCity(city);
  return DEFAULT_INDIA_TIMEZONE;
}

export function classifyMealPeriod(localHour: number): MealPeriod {
  const hour = ((Math.floor(localHour) % 24) + 24) % 24;
  if (hour >= 6 && hour < 11) return 'breakfast';
  if (hour >= 11 && hour < 16) return 'lunch';
  if (hour >= 16 && hour < 19) return 'evening_snacks';
  if (hour >= 19 && hour < 23) return 'dinner';
  return 'late_night';
}

export function getLocalClockForCity(
  rawCity: string,
  now: Date = new Date()
): LocalCityClock {
  const city = resolveSupportedCity(rawCity);
  const timezone = resolveCityTimezone(city);

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const parts = formatter.formatToParts(now);
  const lookup = new Map<string, string>();
  for (const part of parts) {
    if (part.type !== 'literal') {
      lookup.set(part.type, part.value);
    }
  }

  const year = lookup.get('year') ?? '2026';
  const month = lookup.get('month') ?? '01';
  const day = lookup.get('day') ?? '01';
  const rawHour = Number(lookup.get('hour') ?? '0');
  const localHour = Number.isFinite(rawHour) ? rawHour % 24 : 0;
  const rawMinute = Number(lookup.get('minute') ?? '0');
  const localMinute = Number.isFinite(rawMinute) ? rawMinute % 60 : 0;
  const rawSecond = Number(lookup.get('second') ?? '0');
  const localSecond = Number.isFinite(rawSecond) ? rawSecond % 60 : 0;

  const pad = (n: number) => String(n).padStart(2, '0');
  const localTimeIso = `${year}-${month}-${day}T${pad(localHour)}:${pad(localMinute)}:${pad(localSecond)}+05:30`;

  const displayHour = localHour % 12 === 0 ? 12 : localHour % 12;
  const amPm = localHour >= 12 ? 'PM' : 'AM';
  const localTimeDisplay = `${displayHour}:${pad(localMinute)} ${amPm} IST`;

  return {
    city,
    timezone,
    localTimeIso,
    localTimeDisplay,
    localHour,
    localMinute,
    localMinutesOfDay: localHour * 60 + localMinute,
  };
}

export function parseOpenHoursWindow(
  openHours: string
): { openMinutes: number; closeMinutes: number } | null {
  if (typeof openHours !== 'string') return null;
  const match = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/.exec(openHours);
  if (!match) return null;

  const openH = Number(match[1]);
  const openM = Number(match[2]);
  const closeH = Number(match[3]);
  const closeM = Number(match[4]);

  if (
    !Number.isInteger(openH) ||
    !Number.isInteger(openM) ||
    !Number.isInteger(closeH) ||
    !Number.isInteger(closeM) ||
    openH < 0 ||
    openH > 23 ||
    closeH < 0 ||
    closeH > 24 ||
    openM < 0 ||
    openM > 59 ||
    closeM < 0 ||
    closeM > 59
  ) {
    return null;
  }

  return {
    openMinutes: openH * 60 + openM,
    closeMinutes: (closeH === 24 ? 24 : closeH) * 60 + closeM,
  };
}

export function evaluateRestaurantOpenStatus(
  isCatalogOpen: boolean,
  openHours: string,
  localMinutesOfDay: number
): OpenHoursEvaluation {
  const window = parseOpenHoursWindow(openHours);
  let withinOpenHours: boolean | null = null;

  if (window) {
    if (window.openMinutes === window.closeMinutes) {
      withinOpenHours = true;
    } else if (window.closeMinutes > window.openMinutes) {
      withinOpenHours =
        localMinutesOfDay >= window.openMinutes &&
        localMinutesOfDay < window.closeMinutes;
    } else {
      // Overnight schedule such as "18:00-02:00"
      withinOpenHours =
        localMinutesOfDay >= window.openMinutes ||
        localMinutesOfDay < window.closeMinutes;
    }
  }

  if (!isCatalogOpen) {
    return {
      isCatalogOpen: false,
      withinOpenHours,
      openNow: false,
      reason: `Closed in live catalog (hours: ${openHours})`,
    };
  }

  if (withinOpenHours === false) {
    return {
      isCatalogOpen: true,
      withinOpenHours: false,
      openNow: false,
      reason: `Catalog active, but outside open_hours (${openHours}) for current local time`,
    };
  }

  return {
    isCatalogOpen: true,
    withinOpenHours,
    openNow: true,
    reason: `Open now (hours: ${openHours})`,
  };
}

export function classifyTemperatureBucket(temperatureC: number): TemperatureBucket {
  if (temperatureC < 20) return 'cool';
  if (temperatureC < 27) return 'mild';
  if (temperatureC < 32) return 'warm';
  return 'hot';
}

export function interpretWmoWeatherCode(code: number): {
  category: WeatherCategory;
  summary: string;
  isRainy: boolean;
} {
  if (code === 0) {
    return { category: 'clear', summary: 'Clear sky', isRainy: false };
  }
  if (code === 1 || code === 2) {
    return { category: 'cloudy', summary: 'Partly cloudy', isRainy: false };
  }
  if (code === 3) {
    return { category: 'cloudy', summary: 'Overcast', isRainy: false };
  }
  if (code === 45 || code === 48) {
    return { category: 'fog', summary: 'Foggy', isRainy: false };
  }
  if (code >= 51 && code <= 57) {
    return { category: 'drizzle', summary: 'Drizzle', isRainy: true };
  }
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) {
    return { category: 'rain', summary: 'Rain', isRainy: true };
  }
  if (code >= 95 && code <= 99) {
    return { category: 'thunderstorm', summary: 'Thunderstorm', isRainy: true };
  }
  return { category: 'unknown', summary: `Weather code ${code}`, isRainy: false };
}

function buildUnavailableWeather(
  city: SupportedCity,
  reason: string,
  nowMs: number
): CityWeatherContext {
  return {
    status: 'unavailable',
    city,
    reason,
    fetchedAt: new Date(nowMs).toISOString(),
    source: 'open-meteo',
  };
}

function parseRetryAfterCooldownMs(
  response: Response,
  fallbackCooldownMs: number,
  nowMs: number
): number {
  const headerVal =
    typeof response.headers?.get === 'function' ? response.headers.get('retry-after') : null;
  if (!headerVal) return fallbackCooldownMs;
  const trimmed = headerVal.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(300_000, Math.max(5_000, Math.round(seconds * 1000)));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs) && dateMs > nowMs) {
    return Math.min(300_000, Math.max(5_000, dateMs - nowMs));
  }
  return fallbackCooldownMs;
}

async function awaitWithAbortSignal(
  promise: Promise<CityWeatherContext>,
  city: SupportedCity,
  nowMs: number,
  signal?: AbortSignal
): Promise<{ weather: CityWeatherContext; abortedByCaller: boolean }> {
  if (!signal) {
    return { weather: await promise, abortedByCaller: false };
  }
  if (signal.aborted) {
    return {
      weather: buildUnavailableWeather(city, 'Weather request cancelled.', nowMs),
      abortedByCaller: true,
    };
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      resolve({
        weather: buildUnavailableWeather(city, 'Weather request cancelled.', nowMs),
        abortedByCaller: true,
      });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (weather) => {
        signal.removeEventListener('abort', onAbort);
        resolve({ weather, abortedByCaller: false });
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export async function fetchCityWeather(
  rawCity: string,
  options: FetchCityWeatherOptions = {}
): Promise<CityWeatherContext> {
  const city = resolveSupportedCity(rawCity);
  const startedAtMs = Date.now();
  const nowMs = options.nowMs ?? startedAtMs;
  const ttlMs = options.ttlMs ?? DEFAULT_WEATHER_CACHE_TTL_MS;
  const cooldownMs = Math.max(
    0,
    options.cooldownMs ?? DEFAULT_WEATHER_RATE_LIMIT_COOLDOWN_MS
  );
  const timeoutMs = options.timeoutMs ?? DEFAULT_WEATHER_TIMEOUT_MS;
  const cache = options.cache ?? defaultWeatherCache;
  const cooldownMap = getCooldownMap(cache);
  const inFlightMap = getInFlightMap(cache);
  const fetchFn = options.fetchFn ?? fetch;

  if (options.signal?.aborted) {
    emitWeatherDiagnostic(options.logger, {
      event: 'weather_fetch',
      provider: 'open-meteo',
      requestedCity: city,
      upstreamHttpStatus: null,
      durationMs: Math.max(0, Date.now() - startedAtMs),
      cacheStatus: options.bypassCache ? 'bypass' : 'miss',
      errorCategory: 'aborted',
    });
    return buildUnavailableWeather(city, 'Weather request cancelled.', nowMs);
  }

  const defaultCoords = getDefaultCoordinatesForCity(city);
  const hasCustomCoords =
    typeof options.lat === 'number' &&
    Number.isFinite(options.lat) &&
    options.lat >= -90 &&
    options.lat <= 90 &&
    typeof options.lng === 'number' &&
    Number.isFinite(options.lng) &&
    options.lng >= -180 &&
    options.lng <= 180 &&
    !(options.lat === 0 && options.lng === 0);
  const lat = hasCustomCoords ? options.lat! : defaultCoords.lat;
  const lng = hasCustomCoords ? options.lng! : defaultCoords.lng;

  const cacheKey = `${city.toLowerCase()}:${lat.toFixed(2)},${lng.toFixed(2)}`;
  if (!options.bypassCache) {
    const cachedEntry = cache.get(cacheKey);
    if (cachedEntry && cachedEntry.expiresAtMs > nowMs) {
      emitWeatherDiagnostic(options.logger, {
        event: 'weather_fetch',
        provider: 'open-meteo',
        requestedCity: city,
        upstreamHttpStatus: null,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        cacheStatus: 'hit',
        errorCategory: 'none',
      });
      return {
        ...cachedEntry.weather,
        cached: true,
      };
    }
    if (cachedEntry) {
      cache.delete(cacheKey);
    }

    const cooldownEntry = cooldownMap.get(cacheKey);
    if (cooldownEntry && cooldownEntry.cooldownUntilMs > nowMs) {
      emitWeatherDiagnostic(options.logger, {
        event: 'weather_fetch',
        provider: 'open-meteo',
        requestedCity: city,
        upstreamHttpStatus: cooldownEntry.upstreamHttpStatus,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        cacheStatus: 'cooldown',
        errorCategory: 'rate_limited',
      });
      return buildUnavailableWeather(city, cooldownEntry.reason, nowMs);
    }
    if (cooldownEntry) {
      cooldownMap.delete(cacheKey);
    }

    const existingInFlight = inFlightMap.get(cacheKey);
    if (existingInFlight) {
      const joined = await awaitWithAbortSignal(existingInFlight, city, nowMs, options.signal);
      emitWeatherDiagnostic(options.logger, {
        event: 'weather_fetch',
        provider: 'open-meteo',
        requestedCity: city,
        upstreamHttpStatus: null,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        cacheStatus: 'deduped',
        errorCategory: joined.abortedByCaller
          ? 'aborted'
          : joined.weather.status === 'available'
            ? 'none'
            : joined.weather.reason.includes('429')
              ? 'rate_limited'
              : 'http_error',
      });
      return joined.weather;
    }
  }

  const url = new URL(OPEN_METEO_FORECAST_URL);
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lng));
  url.searchParams.set(
    'current',
    'temperature_2m,relative_humidity_2m,precipitation,weather_code'
  );
  url.searchParams.set('timezone', DEFAULT_INDIA_TIMEZONE);

  const executeUpstreamFetch = async (): Promise<CityWeatherContext> => {
    const timeoutController = new AbortController();
    let timedOut = false;
    let upstreamHttpStatus: number | null = null;
    let errorCategory: WeatherErrorCategory = 'none';
    const timer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort(new Error(`Weather fetch timed out after ${timeoutMs}ms.`));
    }, Math.max(50, timeoutMs));

    const cacheStatus: WeatherCacheStatus = options.bypassCache ? 'bypass' : 'miss';

    try {
      const response = await fetchFn(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: timeoutController.signal,
      });

      if (!response) {
        errorCategory = 'invalid_payload';
        return buildUnavailableWeather(city, 'Weather service returned an empty response.', nowMs);
      }

      upstreamHttpStatus = response.status;
      if (response.status === 429) {
        errorCategory = 'rate_limited';
        const reason = 'Weather service rate limit exceeded (HTTP 429).';
        if (!options.bypassCache && cooldownMs > 0) {
          const effectiveCooldown = parseRetryAfterCooldownMs(response, cooldownMs, nowMs);
          cooldownMap.set(cacheKey, {
            reason,
            cooldownUntilMs: nowMs + effectiveCooldown,
            upstreamHttpStatus: 429,
          });
        }
        return buildUnavailableWeather(city, reason, nowMs);
      }
      if (!response.ok) {
        errorCategory = 'http_error';
        return buildUnavailableWeather(
          city,
          `Weather service returned HTTP ${response.status}.`,
          nowMs
        );
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        errorCategory = 'invalid_json';
        return buildUnavailableWeather(city, 'Weather service returned invalid JSON.', nowMs);
      }

      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        errorCategory = 'invalid_payload';
        return buildUnavailableWeather(city, 'Malformed weather response object.', nowMs);
      }

      const payloadRecord = payload as { error?: unknown; reason?: unknown; current?: unknown };
      if (payloadRecord.error === true) {
        errorCategory = 'api_error';
        const apiReason =
          typeof payloadRecord.reason === 'string' && payloadRecord.reason.trim().length > 0
            ? payloadRecord.reason.trim()
            : 'Weather service rejected the forecast request.';
        return buildUnavailableWeather(city, apiReason, nowMs);
      }

      const current = payloadRecord.current;
      if (!current || typeof current !== 'object' || Array.isArray(current)) {
        errorCategory = 'invalid_payload';
        return buildUnavailableWeather(city, 'Weather response missing current conditions.', nowMs);
      }

      const currentRecord = current as Record<string, unknown>;
      const temp = currentRecord.temperature_2m;
      const weatherCode = currentRecord.weather_code;

      if (
        typeof temp !== 'number' ||
        !Number.isFinite(temp) ||
        temp < -50 ||
        temp > 60 ||
        typeof weatherCode !== 'number' ||
        !Number.isInteger(weatherCode) ||
        weatherCode < 0 ||
        weatherCode > 99
      ) {
        errorCategory = 'invalid_payload';
        return buildUnavailableWeather(
          city,
          'Weather response contained incomplete or invalid readings.',
          nowMs
        );
      }

      const humidity =
        typeof currentRecord.relative_humidity_2m === 'number' &&
        Number.isFinite(currentRecord.relative_humidity_2m)
          ? Math.round(currentRecord.relative_humidity_2m)
          : null;
      const precipitation =
        typeof currentRecord.precipitation === 'number' &&
        Number.isFinite(currentRecord.precipitation)
          ? Math.round(currentRecord.precipitation * 10) / 10
          : null;

      const interpreted = interpretWmoWeatherCode(weatherCode);
      const roundedTemp = Math.round(temp * 10) / 10;
      const isRainy = interpreted.isRainy || (precipitation !== null && precipitation >= 0.5);

      const weather: Extract<CityWeatherContext, { status: 'available' }> = {
        status: 'available',
        city,
        temperatureC: roundedTemp,
        weatherCode,
        category: interpreted.category,
        summary: interpreted.summary,
        temperatureBucket: classifyTemperatureBucket(roundedTemp),
        precipitationMm: precipitation,
        relativeHumidity: humidity,
        isRainy,
        cached: false,
        fetchedAt: new Date(nowMs).toISOString(),
        source: 'open-meteo',
      };

      if (ttlMs > 0) {
        cache.set(cacheKey, {
          weather,
          expiresAtMs: nowMs + ttlMs,
        });
      }
      cooldownMap.delete(cacheKey);

      return weather;
    } catch (error) {
      if (timedOut) {
        errorCategory = 'timeout';
        return buildUnavailableWeather(city, 'Weather service request timed out.', nowMs);
      }
      errorCategory = 'network_error';
      const reason =
        error instanceof Error && error.message
          ? 'Weather service temporarily unreachable.'
          : 'Weather service unavailable.';
      return buildUnavailableWeather(city, reason, nowMs);
    } finally {
      clearTimeout(timer);
      emitWeatherDiagnostic(options.logger, {
        event: 'weather_fetch',
        provider: 'open-meteo',
        requestedCity: city,
        upstreamHttpStatus,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        cacheStatus,
        errorCategory,
      });
    }
  };

  const fetchPromise = executeUpstreamFetch();
  if (!options.bypassCache) {
    inFlightMap.set(cacheKey, fetchPromise);
    void fetchPromise.finally(() => {
      if (inFlightMap.get(cacheKey) === fetchPromise) {
        inFlightMap.delete(cacheKey);
      }
    });
  }

  const resolved = await awaitWithAbortSignal(fetchPromise, city, nowMs, options.signal);
  if (resolved.abortedByCaller) {
    emitWeatherDiagnostic(options.logger, {
      event: 'weather_fetch',
      provider: 'open-meteo',
      requestedCity: city,
      upstreamHttpStatus: null,
      durationMs: Math.max(0, Date.now() - startedAtMs),
      cacheStatus: options.bypassCache ? 'bypass' : 'miss',
      errorCategory: 'aborted',
    });
  }
  return resolved.weather;
}

export async function buildContextualRecommendationContext(
  options: BuildContextualInfoOptions
): Promise<TurnContextualInfo> {
  const now = options.now ?? new Date();
  const clock = getLocalClockForCity(options.city, now);
  const mealPeriod = classifyMealPeriod(clock.localHour);
  const mealMeta = MEAL_PERIOD_LABELS[mealPeriod];

  const weather = await fetchCityWeather(clock.city, {
    lat: options.lat,
    lng: options.lng,
    fetchFn: options.fetchFn,
    nowMs: now.getTime(),
    ttlMs: options.ttlMs,
    cooldownMs: options.cooldownMs,
    timeoutMs: options.timeoutMs,
    cache: options.cache,
    signal: options.signal,
    bypassCache: options.bypassCache,
    logger: options.logger,
  });

  return {
    city: clock.city,
    timezone: clock.timezone,
    localTimeIso: clock.localTimeIso,
    localTimeDisplay: clock.localTimeDisplay,
    localHour: clock.localHour,
    localMinute: clock.localMinute,
    localMinutesOfDay: clock.localMinutesOfDay,
    mealPeriod,
    mealLabel: mealMeta.label,
    mealGuidance: mealMeta.guidance,
    weather,
  };
}

export function toDiscoverySignals(
  info: TurnContextualInfo
): ContextualDiscoverySignals {
  if (info.weather.status === 'available') {
    return {
      mealPeriod: info.mealPeriod,
      localMinutesOfDay: info.localMinutesOfDay,
      weatherStatus: 'available',
      weatherCategory: info.weather.category,
      temperatureC: info.weather.temperatureC,
      isRainy: info.weather.isRainy,
    };
  }
  return {
    mealPeriod: info.mealPeriod,
    localMinutesOfDay: info.localMinutesOfDay,
    weatherStatus: 'unavailable',
  };
}

const MEAL_DISH_TERMS: Readonly<Record<MealPeriod, readonly string[]>> = {
  breakfast: [
    'idli',
    'dosa',
    'upma',
    'medu vada',
    'vada',
    'aloo paratha',
    'paratha',
    'chole bhature',
    'sprouts',
    'millet khichdi',
    'khichdi',
  ],
  lunch: [
    'thali',
    'biryani',
    'dal makhani',
    'jeera rice',
    'lemon rice',
    'paneer butter masala',
    'kadai paneer',
    'butter chicken',
    'rogan josh',
    'bowl',
    'quinoa salad',
    'salad',
    'khichdi',
    'fried rice',
  ],
  evening_snacks: [
    'vada pav',
    'pani puri',
    'dabeli',
    'bhel puri',
    'pav bhaji',
    'medu vada',
    'kathi roll',
    'sprouts chaat',
    'chaat',
    'chikki',
    'gulab jamun',
    'brownie',
  ],
  dinner: [
    'biryani',
    'paneer butter masala',
    'kadai paneer',
    'dal makhani',
    'butter chicken',
    'rogan josh',
    'prawn curry',
    'crab masala',
    'hakka noodles',
    'manchurian',
    'chilli paneer',
    'dosa',
    'pav bhaji',
  ],
  late_night: [
    'kathi roll',
    'biryani',
    'fried rice',
    'hakka noodles',
    'manchurian',
    'chilli paneer',
    'pav bhaji',
    'brownie',
    'gulab jamun',
  ],
};

const MEAL_CUISINE_BOOST: Readonly<Record<MealPeriod, readonly string[]>> = {
  breakfast: ['south indian', 'healthy'],
  lunch: ['north indian', 'biryani', 'healthy', 'seafood', 'south indian'],
  evening_snacks: ['street food', 'desserts', 'south indian'],
  dinner: ['north indian', 'biryani', 'chinese', 'seafood', 'south indian'],
  late_night: ['chinese', 'biryani', 'street food', 'desserts'],
};

const RAIN_OR_COOL_TERMS: readonly string[] = [
  'vada pav',
  'pav bhaji',
  'dabeli',
  'medu vada',
  'idli sambar',
  'aloo paratha',
  'manchurian',
  'chilli paneer',
  'hakka noodles',
  'gulab jamun',
  'dal makhani',
  'khichdi',
  'biryani',
  'kathi roll',
];

const HOT_WEATHER_TERMS: readonly string[] = [
  'fruit custard',
  'rasmalai',
  'quinoa salad',
  'paneer tikka salad',
  'salad',
  'sprouts chaat',
  'bhel puri',
  'pani puri',
  'lemon rice',
  'idli sambar',
  'veg thali',
];

export interface ContextualAffinityScore {
  /** Bounded post-filter score adjustment (applied only after deterministic policy filters pass). */
  bonus: number;
  reasons: string[];
  openWithinHours: boolean | null;
}

export function scoreContextualAffinity(input: {
  dishName: string;
  cuisine: string;
  isOpen: boolean;
  openHours: string;
  signals: ContextualDiscoverySignals;
}): ContextualAffinityScore {
  const dishLower = input.dishName.toLowerCase();
  const cuisineLower = input.cuisine.toLowerCase();
  const reasons: string[] = [];
  let bonus = 0;

  const openEval = evaluateRestaurantOpenStatus(
    input.isOpen,
    input.openHours,
    input.signals.localMinutesOfDay
  );

  if (openEval.withinOpenHours === true) {
    bonus += 0.04;
    reasons.push(`Open now (${input.openHours})`);
  } else if (openEval.withinOpenHours === false) {
    // Keep policy filtering unchanged while demoting out-of-hours kitchens in contextual suggestions
    bonus -= 0.14;
    reasons.push(`Outside open hours (${input.openHours})`);
  }

  const dishTerms = MEAL_DISH_TERMS[input.signals.mealPeriod];
  if (dishTerms.some((term) => dishLower.includes(term))) {
    bonus += 0.07;
    reasons.push(`Fits ${MEAL_PERIOD_LABELS[input.signals.mealPeriod].label.toLowerCase()}`);
  } else if (MEAL_CUISINE_BOOST[input.signals.mealPeriod].includes(cuisineLower)) {
    bonus += 0.03;
    reasons.push(`${input.cuisine} suits ${MEAL_PERIOD_LABELS[input.signals.mealPeriod].label.toLowerCase()}`);
  }

  if (input.signals.weatherStatus === 'available') {
    const temp = input.signals.temperatureC;
    const isRainOrCool =
      input.signals.isRainy === true || (typeof temp === 'number' && temp < 20);
    const isHot = typeof temp === 'number' && temp >= 32;

    if (isRainOrCool && RAIN_OR_COOL_TERMS.some((term) => dishLower.includes(term))) {
      bonus += 0.05;
      reasons.push(
        input.signals.isRainy ? 'Warm comfort pick for rain' : 'Comfort pick for cool weather'
      );
    } else if (isHot && HOT_WEATHER_TERMS.some((term) => dishLower.includes(term))) {
      bonus += 0.05;
      reasons.push('Light & refreshing pick for warm weather');
    }
  }

  return {
    bonus: Math.round(bonus * 10000) / 10000,
    reasons,
    openWithinHours: openEval.withinOpenHours,
  };
}

export function formatContextPromptLine(info: TurnContextualInfo): string {
  const weatherDesc =
    info.weather.status === 'available'
      ? `available (${info.weather.temperatureC}°C, ${info.weather.summary}${
          info.weather.isRainy ? ', rainy' : ''
        }${info.weather.precipitationMm !== null ? `, precip=${info.weather.precipitationMm}mm` : ''}${
          info.weather.relativeHumidity !== null ? `, humidity=${info.weather.relativeHumidity}%` : ''
        })`
      : `unavailable (${info.weather.reason})`;

  return `CONTEXT (live server telemetry via open-meteo): city=${info.city}; localTime=${info.localTimeDisplay} (${info.timezone}); mealPeriod=${info.mealPeriod} (${info.mealLabel}); weather=${weatherDesc}`;
}
