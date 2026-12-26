import type { DatasetAllergen, PolicyStage } from '../../shared/types/policy.ts';
import {
  CITY_DEFAULT_COORDINATES,
  SUPPORTED_CITIES,
  SUPPORTED_DIETS,
} from '../auth/constants.ts';

export { CITY_DEFAULT_COORDINATES, SUPPORTED_CITIES, SUPPORTED_DIETS };

export const DATASET_ALLERGENS: readonly DatasetAllergen[] = [
  'dairy',
  'gluten',
  'soy',
  'peanut',
  'tree_nut',
  'egg',
  'shellfish',
] as const;

export const DATASET_ALLERGEN_SET: ReadonlySet<string> = new Set(DATASET_ALLERGENS);

export const ALLERGEN_ALIAS_MAP: Readonly<Record<string, readonly DatasetAllergen[]>> = {
  groundnut: ['peanut'],
  moongphali: ['peanut'],
  doodh: ['dairy'],
  lactose: ['dairy'],
  anda: ['egg'],
  kaju: ['tree_nut'],
  badam: ['tree_nut'],
  wheat: ['gluten'],
  nuts: ['peanut', 'tree_nut'],
};

export const FISH_ALLERGY_DECLARATION_TERMS: readonly string[] = [
  'fish',
  'machli',
  'macchi',
] as const;

export const FISH_NAME_KEYWORDS: readonly string[] = [
  'fish',
  'pomfret',
  'rohu',
  'surmai',
  'salmon',
  'tuna',
  'mackerel',
  'hilsa',
  'bhetki',
  'rawas',
  'seer',
  'katla',
  'basa',
  'cod',
  'sardine',
  'anchovy',
  'tilapia',
  'kingfish',
  'bangda',
  'bombil',
  'machli',
  'macchi',
] as const;

export const HIGH_VALUE_ACKNOWLEDGEMENT_THRESHOLD = 2000;

export const SUSPICIOUS_RESTAURANT_IDS: readonly string[] = [
  'R007',
  'R023',
  'R041',
  'R058',
  'R077',
  'R096',
  'R111',
  'R118',
] as const;

export const SUSPICIOUS_RESTAURANT_ID_SET: ReadonlySet<string> = new Set(
  SUSPICIOUS_RESTAURANT_IDS
);

export const POLICY_EVALUATION_ORDER: readonly PolicyStage[] = [
  'city',
  'restaurant_open',
  'diet',
  'allergen',
  'dish_cuisine_match',
  'price',
  'eta',
] as const;
