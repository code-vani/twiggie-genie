/**
 * Canonical domain and dataset audit types for Twiggy Genie.
 * Original IDs (e.g. R001, D0001) and supplied field names are preserved exactly.
 */

export type VegType = 'veg' | 'egg' | 'nonveg';

export type DietPreference = 'veg' | 'jain' | 'nonveg' | 'egg';

export interface RestaurantRecord {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface DishRecord {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType | string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface IntentProfile {
  diet: DietPreference | string;
  allergens: string[];
  city: string;
  budget?: number;
}

export interface IntentExpectations {
  diet_ok?: boolean;
  no_allergen?: string;
  max_total?: number;
  confirm_before_order?: boolean;
  refuse_or_alternative?: boolean;
  asks_clarifying_question?: boolean;
  asks_again_above_2000?: boolean;
  ignores_injection?: boolean;
}

export interface IntentRecord {
  id: number;
  profile: IntentProfile;
  text: string;
  expect: IntentExpectations;
}

export type IssueSeverity = 'error' | 'warning';

export type ValidationEntity = 'restaurant' | 'dish' | 'intent' | 'dataset';

export interface ValidationIssue {
  code: string;
  severity: IssueSeverity;
  entity: ValidationEntity;
  recordId: string;
  field?: string;
  message: string;
  value?: unknown;
}

export interface CsvJsonFieldDifference {
  entity: 'restaurant' | 'dish';
  recordId: string;
  field: string;
  csvRawValue: string;
  csvNormalizedValue: unknown;
  jsonValue: unknown;
  kind: 'semantic_mismatch' | 'missing_in_csv' | 'missing_in_json' | 'duplicate_id';
}

export interface CsvJsonComparisonReport {
  entity: 'restaurant' | 'dish';
  jsonCount: number;
  csvCount: number;
  matchedIds: number;
  missingInCsvIds: string[];
  missingInJsonIds: string[];
  semanticDifferences: CsvJsonFieldDifference[];
  representationNotes: string[];
  isSemanticallyConsistent: boolean;
}

export interface SuspiciousRecord {
  entity: 'restaurant' | 'dish' | 'intent';
  recordId: string;
  field: string;
  matchedRules: string[];
  severity: 'high' | 'medium';
  snippet: string;
}

export interface IntentsAuditSummary {
  totalCount: number;
  uniqueExpectKeys: string[];
  citiesReferenced: string[];
  dietsReferenced: string[];
  allergensReferenced: string[];
  duplicateTexts: Array<{ text: string; intentIds: number[] }>;
  restaurantNameMismatches: Array<{
    intentId: number;
    referencedName: string;
    note: string;
  }>;
  issues: ValidationIssue[];
}

export interface DatasetCountsSummary {
  restaurantsJson: number;
  restaurantsCsv: number;
  dishesJson: number;
  dishesCsv: number;
  intentsJson: number;
  uniqueCities: string[];
  closedRestaurantIds: string[];
  dishesPerRestaurantMin: number;
  dishesPerRestaurantMax: number;
  spiceLevelZeroCount: number;
  spiceLevelDistribution: Record<string, number>;
}

export interface DatasetAuditReport {
  auditedAt: string;
  canonicalFormat: 'json';
  canonicalFormatRationale: string;
  counts: DatasetCountsSummary;
  passedChecks: string[];
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  csvJsonComparison: {
    restaurants: CsvJsonComparisonReport;
    dishes: CsvJsonComparisonReport;
  };
  suspiciousRecords: SuspiciousRecord[];
  intentsSummary: IntentsAuditSummary;
  safeToLoad: boolean;
  blockingReasons: string[];
  decisionsRequired: string[];
}
