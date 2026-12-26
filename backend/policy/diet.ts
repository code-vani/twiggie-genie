import type { SupportedDiet } from '../../shared/types/auth.ts';
import type { DietAssessment } from '../../shared/types/policy.ts';
import { SUPPORTED_DIETS } from './constants.ts';
import { PolicyValidationError } from './errors.ts';

const VALID_DISH_VEG_TYPES = new Set(['veg', 'egg', 'nonveg']);
const VALID_USER_DIET_SET = new Set<string>(SUPPORTED_DIETS);

export function normalizeDietPreference(rawDiet: unknown): SupportedDiet {
  if (typeof rawDiet !== 'string' || rawDiet.trim() === '') {
    throw new PolicyValidationError(
      `Invalid user diet preference. Supported diets: ${SUPPORTED_DIETS.join(', ')}.`,
      'INVALID_USER_DIET'
    );
  }
  const normalized = rawDiet.trim().toLowerCase();
  if (!VALID_USER_DIET_SET.has(normalized)) {
    throw new PolicyValidationError(
      `Unsupported user diet "${rawDiet.trim()}". Supported diets: ${SUPPORTED_DIETS.join(', ')}.`,
      'UNSUPPORTED_USER_DIET'
    );
  }
  return normalized as SupportedDiet;
}

export function evaluateDishDiet(
  rawUserDiet: unknown,
  dishVegType: unknown,
  dishJainFriendly: unknown
): DietAssessment {
  const userDiet = normalizeDietPreference(rawUserDiet);

  if (
    typeof dishVegType !== 'string' ||
    !VALID_DISH_VEG_TYPES.has(dishVegType.trim().toLowerCase()) ||
    typeof dishJainFriendly !== 'boolean'
  ) {
    return {
      passed: false,
      userDiet,
      dishVegType: typeof dishVegType === 'string' ? dishVegType : String(dishVegType),
      jainFriendly: typeof dishJainFriendly === 'boolean' ? dishJainFriendly : false,
      failureCode: 'INVALID_DISH_DIET_METADATA',
      failureReason:
        'Dish dietary metadata (veg_type or jain_friendly) is missing or malformed; failing safely.',
    };
  }

  const vegType = dishVegType.trim().toLowerCase() as 'veg' | 'egg' | 'nonveg';

  let passed = false;
  switch (userDiet) {
    case 'veg':
      passed = vegType === 'veg';
      break;
    case 'jain':
      passed = vegType === 'veg' && dishJainFriendly === true;
      break;
    case 'eggetarian':
      passed = vegType === 'veg' || vegType === 'egg';
      break;
    case 'nonveg':
      passed = true;
      break;
  }

  if (passed) {
    return {
      passed: true,
      userDiet,
      dishVegType: vegType,
      jainFriendly: dishJainFriendly,
      failureCode: null,
      failureReason: null,
    };
  }

  const reason =
    userDiet === 'jain'
      ? vegType !== 'veg'
        ? `Dish is "${vegType}", which violates Jain vegetarian requirement.`
        : 'Dish is not marked jain_friendly=true.'
      : `Dish veg_type "${vegType}" is incompatible with "${userDiet}" diet.`;

  return {
    passed: false,
    userDiet,
    dishVegType: vegType,
    jainFriendly: dishJainFriendly,
    failureCode: 'DIET_INCOMPATIBLE',
    failureReason: reason,
  };
}
