import type { SupportedCity } from '../../shared/types/auth.ts';
import type {
  EtaEstimateResult,
  EtaPolicyAssessment,
  PolicyCoordinates,
} from '../../shared/types/policy.ts';
import { CITY_DEFAULT_COORDINATES, SUPPORTED_CITIES } from './constants.ts';
import { PolicyValidationError } from './errors.ts';

const EARTH_RADIUS_KM = 6371;
const ETA_TRAVEL_MINUTES_PER_KM = 3;
export const ETA_NON_GUARANTEE_DISCLAIMER =
  'Estimated delivery time only; not a guaranteed delivery time.';

export function resolveSupportedCity(rawCity: unknown): SupportedCity {
  if (typeof rawCity !== 'string' || rawCity.trim() === '') {
    throw new PolicyValidationError(
      `City is required. Supported cities: ${SUPPORTED_CITIES.join(', ')}.`,
      'INVALID_CITY'
    );
  }
  const normalized = rawCity.trim().toLowerCase();
  const match = SUPPORTED_CITIES.find((city) => city.toLowerCase() === normalized);
  if (!match) {
    throw new PolicyValidationError(
      `Unsupported city "${rawCity.trim()}". Supported cities: ${SUPPORTED_CITIES.join(', ')}.`,
      'UNSUPPORTED_CITY'
    );
  }
  return match;
}

export function getDefaultCoordinatesForCity(rawCity: unknown): PolicyCoordinates {
  const city = resolveSupportedCity(rawCity);
  return { ...CITY_DEFAULT_COORDINATES[city] };
}

export function validateCoordinates(
  coords: unknown,
  label: string = 'Coordinates'
): PolicyCoordinates {
  if (typeof coords !== 'object' || coords === null || Array.isArray(coords)) {
    throw new PolicyValidationError(`${label} must be a { lat, lng } object.`, 'INVALID_COORDINATES');
  }
  const { lat, lng } = coords as Partial<PolicyCoordinates>;
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new PolicyValidationError(
      `${label} latitude must be a finite number between -90 and 90.`,
      'INVALID_COORDINATES'
    );
  }
  if (typeof lng !== 'number' || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw new PolicyValidationError(
      `${label} longitude must be a finite number between -180 and 180.`,
      'INVALID_COORDINATES'
    );
  }
  return { lat, lng };
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineKm(origin: PolicyCoordinates, destination: PolicyCoordinates): number {
  const validOrigin = validateCoordinates(origin, 'Origin');
  const validDestination = validateCoordinates(destination, 'Destination');

  const dLat = toRadians(validDestination.lat - validOrigin.lat);
  const dLng = toRadians(validDestination.lng - validOrigin.lng);
  const lat1 = toRadians(validOrigin.lat);
  const lat2 = toRadians(validDestination.lat);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const km = EARTH_RADIUS_KM * c;

  return Math.round(km * 1000) / 1000;
}

export interface EstimateEtaInput {
  prepMinutesList: number[];
  origin: PolicyCoordinates;
  destination: PolicyCoordinates;
}

/**
 * Exact ETA estimate formula:
 * max(prep_minutes in cart) + ceil(haversine_km * 3)
 * Always returned as an estimate (`isEstimate: true`), never a guarantee.
 */
export function estimateEtaMinutes(input: EstimateEtaInput): EtaEstimateResult {
  if (!Array.isArray(input.prepMinutesList) || input.prepMinutesList.length === 0) {
    throw new PolicyValidationError(
      'At least one dish prep_minutes value is required to estimate ETA.',
      'INVALID_PREP_MINUTES'
    );
  }

  for (const minutes of input.prepMinutesList) {
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
      throw new PolicyValidationError(
        'Each dish prep_minutes value must be a positive finite number.',
        'INVALID_PREP_MINUTES'
      );
    }
  }

  const maxPrepMinutes = Math.max(...input.prepMinutesList);
  const distanceKm = haversineKm(input.origin, input.destination);
  const travelMinutes = Math.ceil(distanceKm * ETA_TRAVEL_MINUTES_PER_KM);
  const estimatedMinutes = maxPrepMinutes + travelMinutes;

  return {
    estimatedMinutes,
    maxPrepMinutes,
    travelMinutes,
    distanceKm,
    isEstimate: true,
    disclaimer: ETA_NON_GUARANTEE_DISCLAIMER,
  };
}

export interface EvaluateEtaPolicyInput extends EstimateEtaInput {
  maxEtaMinutes?: number | null;
}

export function evaluateEtaPolicy(input: EvaluateEtaPolicyInput): EtaPolicyAssessment {
  const maxEtaMinutes = input.maxEtaMinutes ?? null;
  if (
    maxEtaMinutes !== null &&
    (typeof maxEtaMinutes !== 'number' || !Number.isFinite(maxEtaMinutes) || maxEtaMinutes <= 0)
  ) {
    throw new PolicyValidationError(
      'Conversational max_eta must be a positive finite number.',
      'INVALID_MAX_ETA'
    );
  }

  const estimate = estimateEtaMinutes({
    prepMinutesList: input.prepMinutesList,
    origin: input.origin,
    destination: input.destination,
  });

  const exceedsMaxEta = maxEtaMinutes !== null && estimate.estimatedMinutes > maxEtaMinutes;

  if (exceedsMaxEta) {
    return {
      ...estimate,
      passed: false,
      maxEtaMinutes,
      exceedsMaxEta: true,
      failureCode: 'EXCEEDS_MAX_ETA',
      failureReason: `Estimated delivery time (~${estimate.estimatedMinutes} min) exceeds max_eta constraint of ${maxEtaMinutes} min.`,
    };
  }

  return {
    ...estimate,
    passed: true,
    maxEtaMinutes,
    exceedsMaxEta: false,
    failureCode: null,
    failureReason: null,
  };
}
