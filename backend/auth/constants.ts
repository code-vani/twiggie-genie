import type { SupportedCity, SupportedDiet } from '../../shared/types/auth.ts';

export const SUPPORTED_DIETS: readonly SupportedDiet[] = [
  'veg',
  'jain',
  'eggetarian',
  'nonveg',
] as const;

export const SUPPORTED_CITIES: readonly SupportedCity[] = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
] as const;

export const CITY_DEFAULT_COORDINATES: Record<SupportedCity, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

export const KNOWN_ALLERGENS: readonly string[] = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'sesame',
  'shellfish',
  'soy',
  'tree_nut',
] as const;

export const REGULAR_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const EVAL_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
