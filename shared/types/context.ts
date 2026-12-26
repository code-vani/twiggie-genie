import type { SupportedCity } from './auth.ts';

export type MealPeriod =
  | 'breakfast'
  | 'lunch'
  | 'evening_snacks'
  | 'dinner'
  | 'late_night';

export type WeatherCategory =
  | 'clear'
  | 'cloudy'
  | 'fog'
  | 'drizzle'
  | 'rain'
  | 'thunderstorm'
  | 'unknown';

export type TemperatureBucket = 'cool' | 'mild' | 'warm' | 'hot';

export interface AvailableCityWeatherContext {
  status: 'available';
  city: SupportedCity;
  temperatureC: number;
  weatherCode: number;
  category: WeatherCategory;
  summary: string;
  temperatureBucket: TemperatureBucket;
  precipitationMm: number | null;
  relativeHumidity: number | null;
  isRainy: boolean;
  cached: boolean;
  fetchedAt: string;
  source: 'open-meteo';
}

export interface UnavailableCityWeatherContext {
  status: 'unavailable';
  city: SupportedCity;
  reason: string;
  fetchedAt: string;
  source: 'open-meteo';
}

export type CityWeatherContext =
  | AvailableCityWeatherContext
  | UnavailableCityWeatherContext;

export interface TurnContextualInfo {
  city: SupportedCity;
  timezone: 'Asia/Kolkata';
  localTimeIso: string;
  localTimeDisplay: string;
  localHour: number;
  localMinute: number;
  localMinutesOfDay: number;
  mealPeriod: MealPeriod;
  mealLabel: string;
  mealGuidance: string;
  weather: CityWeatherContext;
}

export interface ContextualDiscoverySignals {
  mealPeriod: MealPeriod;
  localMinutesOfDay: number;
  weatherStatus: 'available' | 'unavailable';
  weatherCategory?: WeatherCategory;
  temperatureC?: number | null;
  isRainy?: boolean;
}
