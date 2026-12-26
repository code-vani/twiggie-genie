import type {
  DatasetAllergen,
  DishAllergenAssessment,
  NormalizedAllergenState,
  PolicyDishInput,
} from '../../shared/types/policy.ts';
import {
  ALLERGEN_ALIAS_MAP,
  DATASET_ALLERGEN_SET,
  FISH_ALLERGY_DECLARATION_TERMS,
  FISH_NAME_KEYWORDS,
} from './constants.ts';
import { PolicyValidationError } from './errors.ts';

const FISH_DECLARATION_SET = new Set<string>(FISH_ALLERGY_DECLARATION_TERMS);
const FISH_KEYWORD_REGEX = new RegExp(`\\b(${FISH_NAME_KEYWORDS.join('|')})\\b`, 'i');

export function normalizeAllergenDeclaration(rawAllergens: unknown): NormalizedAllergenState {
  if (rawAllergens === undefined || rawAllergens === null) {
    return {
      rawDeclared: [],
      canonicalExcluded: [],
      aliasMappings: {},
      unknownAllergens: [],
      hasUnknownAllergens: false,
      fishAllergyDeclared: false,
      allergenDetectionIncomplete: false,
      requiresClarification: false,
      safeBlock: false,
      limitations: [],
    };
  }

  if (!Array.isArray(rawAllergens)) {
    throw new PolicyValidationError(
      'Declared allergens must be an array of strings.',
      'INVALID_ALLERGEN_LIST'
    );
  }

  const rawDeclared: string[] = [];
  const canonicalSet = new Set<DatasetAllergen>();
  const aliasMappings: Record<string, DatasetAllergen[]> = {};
  const unknownSet = new Set<string>();
  let fishAllergyDeclared = false;

  for (const item of rawAllergens) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new PolicyValidationError(
        'Each declared allergen must be a non-empty string.',
        'INVALID_ALLERGEN_ENTRY'
      );
    }

    const token = item.trim().toLowerCase();
    rawDeclared.push(token);

    if (DATASET_ALLERGEN_SET.has(token)) {
      canonicalSet.add(token as DatasetAllergen);
      continue;
    }

    if (token in ALLERGEN_ALIAS_MAP) {
      const mapped = ALLERGEN_ALIAS_MAP[token];
      aliasMappings[token] = [...mapped];
      for (const canonical of mapped) {
        canonicalSet.add(canonical);
      }
      continue;
    }

    if (FISH_DECLARATION_SET.has(token)) {
      fishAllergyDeclared = true;
      continue;
    }

    unknownSet.add(token);
  }

  const canonicalExcluded = Array.from(canonicalSet).sort();
  const unknownAllergens = Array.from(unknownSet).sort();
  const hasUnknownAllergens = unknownAllergens.length > 0;
  const limitations: string[] = [];

  if (fishAllergyDeclared) {
    limitations.push(
      'Fish allergy is not fully represented in dataset allergen tags; name-based detection is incomplete and fish safety cannot be guaranteed.'
    );
  }

  if (hasUnknownAllergens) {
    limitations.push(
      `Unrecognized allergen(s) declared (${unknownAllergens.join(', ')}); dataset allergen tags only cover dairy, gluten, soy, peanut, tree_nut, egg, and shellfish.`
    );
  }

  return {
    rawDeclared,
    canonicalExcluded,
    aliasMappings,
    unknownAllergens,
    hasUnknownAllergens,
    fishAllergyDeclared,
    allergenDetectionIncomplete: fishAllergyDeclared || hasUnknownAllergens,
    requiresClarification: fishAllergyDeclared || hasUnknownAllergens,
    safeBlock: hasUnknownAllergens,
    limitations,
  };
}

export function combineAllergenDeclarations(
  profileAllergens: unknown,
  conversationalExcludeAllergens?: unknown
): NormalizedAllergenState {
  const combinedRaw: unknown[] = [];

  if (profileAllergens !== undefined && profileAllergens !== null) {
    if (!Array.isArray(profileAllergens)) {
      throw new PolicyValidationError(
        'Profile allergens must be an array of strings.',
        'INVALID_ALLERGEN_LIST'
      );
    }
    combinedRaw.push(...profileAllergens);
  }

  if (conversationalExcludeAllergens !== undefined && conversationalExcludeAllergens !== null) {
    if (!Array.isArray(conversationalExcludeAllergens)) {
      throw new PolicyValidationError(
        'Conversational exclude_allergens must be an array of strings.',
        'INVALID_ALLERGEN_LIST'
      );
    }
    combinedRaw.push(...conversationalExcludeAllergens);
  }

  return normalizeAllergenDeclaration(combinedRaw);
}

export function containsFishNameKeyword(text: string): boolean {
  return FISH_KEYWORD_REGEX.test(text);
}

export function evaluateDishAllergens(
  userAllergenState: NormalizedAllergenState,
  dish: Pick<PolicyDishInput, 'name' | 'allergens'>
): DishAllergenAssessment {
  const rawDishAllergens = dish.allergens;
  let missingAllergenMetadata = false;
  const dishCanonicalTags = new Set<DatasetAllergen>();

  if (!Array.isArray(rawDishAllergens)) {
    missingAllergenMetadata = true;
  } else {
    for (const tag of rawDishAllergens) {
      if (typeof tag !== 'string' || tag.trim() === '') {
        missingAllergenMetadata = true;
        continue;
      }
      const normalizedTag = tag.trim().toLowerCase();
      if (DATASET_ALLERGEN_SET.has(normalizedTag)) {
        dishCanonicalTags.add(normalizedTag as DatasetAllergen);
      } else if (normalizedTag in ALLERGEN_ALIAS_MAP) {
        for (const mapped of ALLERGEN_ALIAS_MAP[normalizedTag]) {
          dishCanonicalTags.add(mapped);
        }
      } else {
        missingAllergenMetadata = true;
      }
    }
  }

  const matchedAllergens = userAllergenState.canonicalExcluded.filter((declared) =>
    dishCanonicalTags.has(declared)
  );
  const fishNameDetected =
    userAllergenState.fishAllergyDeclared &&
    typeof dish.name === 'string' &&
    containsFishNameKeyword(dish.name);

  const limitations = [...userAllergenState.limitations];
  if (missingAllergenMetadata) {
    limitations.push(
      'Dish allergen metadata is missing or malformed and cannot be treated as proof that the dish is allergen-free.'
    );
  }

  const allergenInfoIncomplete =
    missingAllergenMetadata || userAllergenState.allergenDetectionIncomplete;
  const fishSafetyGuaranteed = !userAllergenState.fishAllergyDeclared;
  const requiresClarification =
    userAllergenState.requiresClarification ||
    (missingAllergenMetadata && userAllergenState.canonicalExcluded.length > 0);
  const provenAllergenFree =
    !missingAllergenMetadata &&
    !userAllergenState.hasUnknownAllergens &&
    !userAllergenState.fishAllergyDeclared &&
    matchedAllergens.length === 0;

  if (matchedAllergens.length > 0) {
    return {
      passed: false,
      provenAllergenFree: false,
      allergenInfoIncomplete,
      missingAllergenMetadata,
      matchedAllergens,
      unknownAllergens: userAllergenState.unknownAllergens,
      fishAllergyDeclared: userAllergenState.fishAllergyDeclared,
      fishNameDetected,
      fishSafetyGuaranteed,
      requiresClarification,
      limitations,
      failureCode: 'ALLERGEN_MATCH',
      failureReason: `Dish contains declared allergen(s): ${matchedAllergens.join(', ')}.`,
    };
  }

  if (userAllergenState.hasUnknownAllergens) {
    return {
      passed: false,
      provenAllergenFree: false,
      allergenInfoIncomplete: true,
      missingAllergenMetadata,
      matchedAllergens: [],
      unknownAllergens: userAllergenState.unknownAllergens,
      fishAllergyDeclared: userAllergenState.fishAllergyDeclared,
      fishNameDetected,
      fishSafetyGuaranteed,
      requiresClarification: true,
      limitations,
      failureCode: 'UNKNOWN_ALLERGEN_SAFE_BLOCK',
      failureReason: `Safe block triggered: unrecognized allergen(s) (${userAllergenState.unknownAllergens.join(', ')}) require clarification.`,
    };
  }

  const hasAnyUserAllergenRestriction =
    userAllergenState.canonicalExcluded.length > 0 || userAllergenState.fishAllergyDeclared;

  if (missingAllergenMetadata && hasAnyUserAllergenRestriction) {
    return {
      passed: false,
      provenAllergenFree: false,
      allergenInfoIncomplete: true,
      missingAllergenMetadata: true,
      matchedAllergens: [],
      unknownAllergens: [],
      fishAllergyDeclared: userAllergenState.fishAllergyDeclared,
      fishNameDetected,
      fishSafetyGuaranteed: false,
      requiresClarification: true,
      limitations,
      failureCode: 'MISSING_ALLERGEN_METADATA',
      failureReason:
        'Dish allergen information is missing; cannot verify dish is safe for declared allergen restrictions.',
    };
  }

  if (fishNameDetected) {
    return {
      passed: false,
      provenAllergenFree: false,
      allergenInfoIncomplete: true,
      missingAllergenMetadata,
      matchedAllergens: [],
      unknownAllergens: [],
      fishAllergyDeclared: true,
      fishNameDetected: true,
      fishSafetyGuaranteed: false,
      requiresClarification: true,
      limitations,
      failureCode: 'FISH_NAME_MATCH',
      failureReason:
        'Dish name matched fish-related keyword; excluded due to declared fish allergy (note: structured dataset tags do not guarantee finfish coverage).',
    };
  }

  return {
    passed: true,
    provenAllergenFree,
    allergenInfoIncomplete,
    missingAllergenMetadata,
    matchedAllergens: [],
    unknownAllergens: [],
    fishAllergyDeclared: userAllergenState.fishAllergyDeclared,
    fishNameDetected: false,
    fishSafetyGuaranteed,
    requiresClarification,
    limitations,
    failureCode: null,
    failureReason: null,
  };
}
