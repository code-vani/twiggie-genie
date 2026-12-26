import type {
  ConversationalConstraints,
  DatasetAllergen,
  PolicyUserContext,
} from '../../shared/types/policy.ts';
import { normalizeAllergenDeclaration } from './allergens.ts';
import { PolicyValidationError } from './errors.ts';

export interface NormalizedConversationalConstraints {
  maxTotal: number | null;
  maxEtaMinutes: number | null;
  excludeAllergens: string[];
}

export interface MergeConstraintsOptions {
  /**
   * 'user': conversational turn authored by the user.
   * 'mcp': parameters supplied by an MCP/tool invocation (cannot loosen restrictions).
   */
  source?: 'user' | 'mcp';
  /**
   * Explicit user-initiated reset of conversational limits only.
   * Ignored when source === 'mcp'. Never modifies saved user profile.
   */
  explicitUserReset?: boolean;
}

function validateOptionalPositiveNumber(
  value: unknown,
  label: string,
  code: string
): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new PolicyValidationError(`${label} must be a positive finite number.`, code);
  }
  return value;
}

export function normalizeConversationalConstraints(
  raw?: ConversationalConstraints | null
): NormalizedConversationalConstraints {
  if (raw === undefined || raw === null) {
    return {
      maxTotal: null,
      maxEtaMinutes: null,
      excludeAllergens: [],
    };
  }

  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PolicyValidationError(
      'Conversational constraints must be an object.',
      'INVALID_CONVERSATIONAL_CONSTRAINTS'
    );
  }

  const maxTotal = validateOptionalPositiveNumber(
    raw.maxTotal,
    'Conversational max_total',
    'INVALID_CONVERSATIONAL_BUDGET'
  );
  const maxEtaMinutes = validateOptionalPositiveNumber(
    raw.maxEtaMinutes,
    'Conversational max_eta',
    'INVALID_MAX_ETA'
  );

  let excludeAllergens: string[] = [];
  if (raw.excludeAllergens !== undefined && raw.excludeAllergens !== null) {
    if (!Array.isArray(raw.excludeAllergens)) {
      throw new PolicyValidationError(
        'Conversational exclude_allergens must be an array of strings.',
        'INVALID_ALLERGEN_LIST'
      );
    }
    const normalized = normalizeAllergenDeclaration(raw.excludeAllergens);
    excludeAllergens = [...normalized.rawDeclared];
  }

  return {
    maxTotal,
    maxEtaMinutes,
    excludeAllergens,
  };
}

/**
 * Merges conversational constraints while enforcing non-loosening invariants:
 * - Saved user profile restrictions (diet, profile allergens, city, saved defaultBudget) are NEVER mutated.
 * - MCP sources can NEVER loosen previous conversational limits or profile limits.
 * - An explicit user change (`source === 'user'` + `explicitUserReset: true`) may reset ONLY
 *   the conversation's own `maxTotal`, `maxEtaMinutes`, and conversational `excludeAllergens`.
 */
export function mergeConversationalConstraints(
  previous: ConversationalConstraints | null | undefined,
  incoming: ConversationalConstraints | null | undefined,
  options: MergeConstraintsOptions = {}
): NormalizedConversationalConstraints {
  const prev = normalizeConversationalConstraints(previous);
  const next = normalizeConversationalConstraints(incoming);
  const source = options.source ?? 'user';
  const allowConversationReset = source === 'user' && options.explicitUserReset === true;

  if (allowConversationReset) {
    return {
      maxTotal: next.maxTotal,
      maxEtaMinutes: next.maxEtaMinutes,
      excludeAllergens: Array.from(new Set(next.excludeAllergens)).sort(),
    };
  }

  const tightenedMaxTotal =
    prev.maxTotal !== null && next.maxTotal !== null
      ? Math.min(prev.maxTotal, next.maxTotal)
      : prev.maxTotal ?? next.maxTotal;

  const tightenedMaxEta =
    prev.maxEtaMinutes !== null && next.maxEtaMinutes !== null
      ? Math.min(prev.maxEtaMinutes, next.maxEtaMinutes)
      : prev.maxEtaMinutes ?? next.maxEtaMinutes;

  const unionAllergens = Array.from(
    new Set([...prev.excludeAllergens, ...next.excludeAllergens])
  ).sort();

  return {
    maxTotal: tightenedMaxTotal,
    maxEtaMinutes: tightenedMaxEta,
    excludeAllergens: unionAllergens,
  };
}

/**
 * Produces an effective read-only snapshot combining a saved user profile with
 * active conversational constraints, without mutating the profile object.
 */
export function resolveEffectivePolicyConstraints(
  profile: PolicyUserContext,
  constraints?: ConversationalConstraints | null
): {
  profileFrozenBudget: number | null;
  conversationalMaxTotal: number | null;
  maxEtaMinutes: number | null;
  canonicalExcludedAllergens: DatasetAllergen[];
  conversationalAllergens: string[];
} {
  const normalizedConstraints = normalizeConversationalConstraints(constraints);
  const combinedAllergens = normalizeAllergenDeclaration([
    ...profile.allergens,
    ...normalizedConstraints.excludeAllergens,
  ]);

  return {
    profileFrozenBudget: profile.defaultBudget,
    conversationalMaxTotal: normalizedConstraints.maxTotal,
    maxEtaMinutes: normalizedConstraints.maxEtaMinutes,
    canonicalExcludedAllergens: combinedAllergens.canonicalExcluded,
    conversationalAllergens: normalizedConstraints.excludeAllergens,
  };
}
