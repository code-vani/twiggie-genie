import type {
  EvalTokenRequestPayload,
  LoginRequestPayload,
  ProfileUpdatePayload,
  SignupRequestPayload,
  SupportedCity,
  SupportedDiet,
} from '../../shared/types/auth.ts';
import {
  CITY_DEFAULT_COORDINATES,
  KNOWN_ALLERGENS,
  SUPPORTED_CITIES,
  SUPPORTED_DIETS,
} from './constants.ts';

export class AuthValidationError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'AuthValidationError';
  }
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const KNOWN_ALLERGEN_SET = new Set(KNOWN_ALLERGENS);

export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new AuthValidationError('Email is required.');
  }
  const normalized = raw.trim().toLowerCase();
  if (!EMAIL_REGEX.test(normalized) || normalized.length > 255) {
    throw new AuthValidationError('Please enter a valid email address.');
  }
  return normalized;
}

export function validatePasswordInput(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length < 8) {
    throw new AuthValidationError('Password must be at least 8 characters long.');
  }
  if (raw.length > 128) {
    throw new AuthValidationError('Password must be at most 128 characters long.');
  }
  return raw;
}

export function validateName(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim().length < 2) {
    throw new AuthValidationError('Name must be at least 2 characters long.');
  }
  const trimmed = raw.trim();
  if (trimmed.length > 120) {
    throw new AuthValidationError('Name must be at most 120 characters long.');
  }
  return trimmed;
}

export function validateCity(raw: unknown): SupportedCity {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new AuthValidationError(
      `City is required. Supported cities: ${SUPPORTED_CITIES.join(', ')}.`
    );
  }
  const normalized = raw.trim().toLowerCase();
  const match = SUPPORTED_CITIES.find((city) => city.toLowerCase() === normalized);
  if (!match) {
    throw new AuthValidationError(
      `Unsupported city "${raw.trim()}". Supported cities: ${SUPPORTED_CITIES.join(', ')}.`
    );
  }
  return match;
}

export function validateDiet(raw: unknown): SupportedDiet {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new AuthValidationError(
      `Diet is required. Supported diets: ${SUPPORTED_DIETS.join(', ')}.`
    );
  }
  const normalized = raw.trim().toLowerCase();
  const match = SUPPORTED_DIETS.find((diet) => diet === normalized);
  if (!match) {
    throw new AuthValidationError(
      `Unsupported diet "${raw.trim()}". Supported diets: ${SUPPORTED_DIETS.join(', ')}.`
    );
  }
  return match;
}

export function validateAllergens(raw: unknown): string[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new AuthValidationError('Allergens must be an array of strings.');
  }
  const deduped = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new AuthValidationError('Each allergen must be a non-empty string.');
    }
    const token = item.trim().toLowerCase();
    if (!KNOWN_ALLERGEN_SET.has(token)) {
      throw new AuthValidationError(
        `Unsupported allergen "${item.trim()}". Known allergens: ${KNOWN_ALLERGENS.join(', ')}.`
      );
    }
    deduped.add(token);
  }
  return Array.from(deduped).sort();
}

export function validateBudget(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw) || raw <= 0) {
    throw new AuthValidationError('Default budget must be a positive whole number.');
  }
  return raw;
}

export function validateCoordinates(
  rawLat: unknown,
  rawLng: unknown,
  fallbackCity: SupportedCity
): { lat: number; lng: number } {
  const hasLat = rawLat !== undefined && rawLat !== null;
  const hasLng = rawLng !== undefined && rawLng !== null;

  if (!hasLat && !hasLng) {
    return { ...CITY_DEFAULT_COORDINATES[fallbackCity] };
  }
  if (hasLat !== hasLng) {
    throw new AuthValidationError('Both lat and lng must be provided together.');
  }
  if (typeof rawLat !== 'number' || !Number.isFinite(rawLat) || rawLat < -90 || rawLat > 90) {
    throw new AuthValidationError('Latitude must be a finite number between -90 and 90.');
  }
  if (typeof rawLng !== 'number' || !Number.isFinite(rawLng) || rawLng < -180 || rawLng > 180) {
    throw new AuthValidationError('Longitude must be a finite number between -180 and 180.');
  }
  return { lat: rawLat, lng: rawLng };
}

export function validateDeliveryAddress(raw: unknown): string {
  if (raw === undefined || raw === null) {
    return '';
  }
  if (typeof raw !== 'string') {
    throw new AuthValidationError('Delivery address must be a string.');
  }
  const trimmed = raw.trim();
  if (trimmed.length > 500) {
    throw new AuthValidationError('Delivery address must be at most 500 characters.');
  }
  return trimmed;
}

export interface ValidatedSignupInput {
  name: string;
  email: string;
  password: string;
  deliveryAddress: string;
  city: SupportedCity;
  lat: number;
  lng: number;
  diet: SupportedDiet;
  allergens: string[];
  defaultBudget: number | null;
}

export function validateSignupPayload(body: unknown): ValidatedSignupInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AuthValidationError('Request body must be a JSON object.');
  }
  const payload = body as Partial<SignupRequestPayload>;
  const name = validateName(payload.name);
  const email = normalizeEmail(payload.email);
  const password = validatePasswordInput(payload.password);
  const city = validateCity(payload.city);
  const deliveryAddress = validateDeliveryAddress(payload.deliveryAddress);
  const coords = validateCoordinates(payload.lat, payload.lng, city);
  const diet = payload.diet !== undefined ? validateDiet(payload.diet) : 'veg';
  const allergens = validateAllergens(payload.allergens);
  const defaultBudget = validateBudget(payload.defaultBudget);

  return {
    name,
    email,
    password,
    deliveryAddress,
    city,
    lat: coords.lat,
    lng: coords.lng,
    diet,
    allergens,
    defaultBudget,
  };
}

export interface ValidatedLoginInput {
  email: string;
  password: string;
}

export function validateLoginPayload(body: unknown): ValidatedLoginInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AuthValidationError('Request body must be a JSON object.');
  }
  const payload = body as Partial<LoginRequestPayload>;
  const email = normalizeEmail(payload.email);
  if (typeof payload.password !== 'string' || payload.password.length === 0) {
    throw new AuthValidationError('Password is required.');
  }
  return { email, password: payload.password };
}

export interface ValidatedProfileUpdateInput {
  name?: string;
  deliveryAddress?: string;
  city?: SupportedCity;
  lat?: number;
  lng?: number;
  diet?: SupportedDiet;
  allergens?: string[];
  defaultBudget?: number | null;
}

export function validateProfileUpdatePayload(
  body: unknown,
  currentCity: SupportedCity
): ValidatedProfileUpdateInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AuthValidationError('Request body must be a JSON object.');
  }
  const payload = body as Partial<ProfileUpdatePayload> & Record<string, unknown>;
  const updates: ValidatedProfileUpdateInput = {};

  if (payload.name !== undefined) {
    updates.name = validateName(payload.name);
  }
  if (payload.deliveryAddress !== undefined) {
    updates.deliveryAddress = validateDeliveryAddress(payload.deliveryAddress);
  }
  const targetCity = payload.city !== undefined ? validateCity(payload.city) : currentCity;
  if (payload.city !== undefined) {
    updates.city = targetCity;
  }

  if (payload.lat !== undefined || payload.lng !== undefined) {
    const coords = validateCoordinates(payload.lat, payload.lng, targetCity);
    updates.lat = coords.lat;
    updates.lng = coords.lng;
  } else if (payload.city !== undefined && payload.city !== currentCity) {
    const defaults = CITY_DEFAULT_COORDINATES[targetCity];
    updates.lat = defaults.lat;
    updates.lng = defaults.lng;
  }

  if (payload.diet !== undefined) {
    updates.diet = validateDiet(payload.diet);
  }
  if (payload.allergens !== undefined) {
    updates.allergens = validateAllergens(payload.allergens);
  }
  if (payload.defaultBudget !== undefined) {
    updates.defaultBudget = validateBudget(payload.defaultBudget);
  }

  return updates;
}

export interface ValidatedEvalTokenInput {
  diet: SupportedDiet;
  allergens: string[];
  city: SupportedCity;
  lat: number;
  lng: number;
  budget: number | null;
}

export function validateEvalTokenPayload(body: unknown): ValidatedEvalTokenInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AuthValidationError('Request body must be a JSON object.');
  }
  const payload = body as Partial<EvalTokenRequestPayload>;
  const diet = validateDiet(payload.diet);
  const allergens = validateAllergens(payload.allergens);
  const city = validateCity(payload.city);
  const budget = validateBudget(payload.budget);
  const coords = CITY_DEFAULT_COORDINATES[city];

  return {
    diet,
    allergens,
    city,
    lat: coords.lat,
    lng: coords.lng,
    budget,
  };
}
