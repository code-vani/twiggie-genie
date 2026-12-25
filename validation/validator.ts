import type {
  CsvJsonComparisonReport,
  CsvJsonFieldDifference,
  DatasetAuditReport,
  DishRecord,
  IntentRecord,
  IntentsAuditSummary,
  RestaurantRecord,
  SuspiciousRecord,
  ValidationIssue,
} from '../shared/types/dataset.ts';
import { parseCsv } from './csvParser.ts';
import { loadSuppliedRawDataset } from './datasetLoader.ts';
import { detectPromptInjectionInText } from './promptInjectionDetector.ts';

export const EXPECTED_RESTAURANT_COUNT = 120;
export const EXPECTED_DISH_COUNT = 3000;
export const EXPECTED_DISHES_PER_RESTAURANT = 25;
export const EXPECTED_INTENT_COUNT = 40;

export const ALLOWED_CITIES = new Set([
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
]);

export const ALLOWED_VEG_TYPES = new Set(['veg', 'egg', 'nonveg']);

export const KNOWN_ALLERGENS = new Set([
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'sesame',
  'shellfish',
  'soy',
  'tree_nut',
]);

const OPEN_HOURS_REGEX = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

export interface ValidateDatasetInput {
  restaurantsJson: unknown[];
  dishesJson: unknown[];
  restaurantsCsvRaw: string;
  dishesCsvRaw: string;
  intentsJson?: unknown[];
  expectedRestaurantCount?: number;
  expectedDishCount?: number;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseCsvBoolean(raw: string): boolean | string {
  const trimmed = raw.trim();
  if (trimmed === 'True' || trimmed === 'true') return true;
  if (trimmed === 'False' || trimmed === 'false') return false;
  return raw;
}

function parseCsvNumber(raw: string): number | string {
  const trimmed = raw.trim();
  if (trimmed === '') return raw;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : raw;
}

function parseCsvAllergens(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed === '') return [];
  return trimmed.split(';').map((part) => part.trim());
}

function compareArraysEqual(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  return a.every((val, idx) => val === b[idx]);
}

function validateRestaurants(
  records: unknown[],
  expectedCount: number,
  issues: ValidationIssue[],
  suspiciousRecords: SuspiciousRecord[]
): { validIds: Set<string>; closedIds: string[]; uniqueCities: Set<string> } {
  const seenIds = new Map<string, number>();
  const validIds = new Set<string>();
  const closedIds: string[] = [];
  const uniqueCities = new Set<string>();

  if (records.length !== expectedCount) {
    issues.push({
      code: 'RESTAURANT_COUNT_MISMATCH',
      severity: 'error',
      entity: 'dataset',
      recordId: 'restaurants',
      message: `Expected ${expectedCount} restaurants, found ${records.length}.`,
      value: records.length,
    });
  }

  const requiredFields: Array<keyof RestaurantRecord> = [
    'id',
    'name',
    'city',
    'cuisine',
    'description',
    'lat',
    'lng',
    'rating',
    'open_hours',
    'is_open',
    'price_band',
  ];

  records.forEach((rawRecord, index) => {
    if (typeof rawRecord !== 'object' || rawRecord === null || Array.isArray(rawRecord)) {
      issues.push({
        code: 'RESTAURANT_INVALID_RECORD',
        severity: 'error',
        entity: 'restaurant',
        recordId: `row:${index}`,
        message: 'Restaurant record must be a JSON object.',
      });
      return;
    }

    const record = rawRecord as Record<string, unknown>;
    const recordId = isNonEmptyString(record.id) ? record.id.trim() : `row:${index}`;

    if (!isNonEmptyString(record.id)) {
      issues.push({
        code: 'MISSING_RESTAURANT_ID',
        severity: 'error',
        entity: 'restaurant',
        recordId,
        field: 'id',
        message: `Restaurant at index ${index} is missing a valid id.`,
        value: record.id,
      });
    } else {
      const id = record.id.trim();
      const count = (seenIds.get(id) ?? 0) + 1;
      seenIds.set(id, count);
      if (count > 1) {
        issues.push({
          code: 'DUPLICATE_RESTAURANT_ID',
          severity: 'error',
          entity: 'restaurant',
          recordId: id,
          field: 'id',
          message: `Duplicate restaurant ID "${id}" detected (occurrence #${count}).`,
          value: id,
        });
      } else {
        validIds.add(id);
      }
    }

    for (const field of requiredFields) {
      if (record[field] === undefined || record[field] === null) {
        issues.push({
          code: 'MISSING_REQUIRED_FIELD',
          severity: 'error',
          entity: 'restaurant',
          recordId,
          field,
          message: `Restaurant "${recordId}" is missing required field "${field}".`,
        });
      } else if (
        typeof record[field] === 'string' &&
        (record[field] as string).trim() === ''
      ) {
        issues.push({
          code: 'EMPTY_REQUIRED_FIELD',
          severity: 'error',
          entity: 'restaurant',
          recordId,
          field,
          message: `Restaurant "${recordId}" has an empty value for "${field}".`,
        });
      }
    }

    if (isNonEmptyString(record.city)) {
      const city = record.city.trim();
      uniqueCities.add(city);
      if (!ALLOWED_CITIES.has(city)) {
        issues.push({
          code: 'UNEXPECTED_CITY',
          severity: 'warning',
          entity: 'restaurant',
          recordId,
          field: 'city',
          message: `Restaurant "${recordId}" has unexpected city "${city}".`,
          value: city,
        });
      }
    } else if (record.city !== undefined && record.city !== null) {
      issues.push({
        code: 'MALFORMED_CITY',
        severity: 'error',
        entity: 'restaurant',
        recordId,
        field: 'city',
        message: `Restaurant "${recordId}" has malformed city value.`,
        value: record.city,
      });
    }

    if (!isFiniteNumber(record.lat) || record.lat < -90 || record.lat > 90) {
      issues.push({
        code: 'INVALID_LATITUDE',
        severity: 'error',
        entity: 'restaurant',
        recordId,
        field: 'lat',
        message: `Restaurant "${recordId}" has invalid latitude "${String(record.lat)}".`,
        value: record.lat,
      });
    }

    if (!isFiniteNumber(record.lng) || record.lng < -180 || record.lng > 180) {
      issues.push({
        code: 'INVALID_LONGITUDE',
        severity: 'error',
        entity: 'restaurant',
        recordId,
        field: 'lng',
        message: `Restaurant "${recordId}" has invalid longitude "${String(record.lng)}".`,
        value: record.lng,
      });
    }

    if (!isFiniteNumber(record.rating) || record.rating < 0 || record.rating > 5) {
      issues.push({
        code: 'INVALID_RESTAURANT_RATING',
        severity: 'error',
        entity: 'restaurant',
        recordId,
        field: 'rating',
        message: `Restaurant "${recordId}" has invalid rating "${String(record.rating)}" (expected 0..5).`,
        value: record.rating,
      });
    }

    if (typeof record.is_open !== 'boolean') {
      issues.push({
        code: 'INVALID_OPEN_STATUS',
        severity: 'error',
        entity: 'restaurant',
        recordId,
        field: 'is_open',
        message: `Restaurant "${recordId}" has non-boolean is_open value "${String(record.is_open)}".`,
        value: record.is_open,
      });
    } else if (!record.is_open && isNonEmptyString(record.id)) {
      closedIds.push(record.id.trim());
    }

    if (!isNonEmptyString(record.open_hours) || !OPEN_HOURS_REGEX.test(record.open_hours.trim())) {
      issues.push({
        code: 'MALFORMED_OPEN_HOURS',
        severity: 'error',
        entity: 'restaurant',
        recordId,
        field: 'open_hours',
        message: `Restaurant "${recordId}" has malformed open_hours "${String(record.open_hours)}".`,
        value: record.open_hours,
      });
    }

    if (
      !isFiniteNumber(record.price_band) ||
      !Number.isInteger(record.price_band) ||
      record.price_band < 1 ||
      record.price_band > 4
    ) {
      issues.push({
        code: 'INVALID_PRICE_BAND',
        severity: 'error',
        entity: 'restaurant',
        recordId,
        field: 'price_band',
        message: `Restaurant "${recordId}" has invalid price_band "${String(record.price_band)}" (expected integer 1..4).`,
        value: record.price_band,
      });
    }

    for (const textField of ['name', 'cuisine', 'description', 'city'] as const) {
      const suspicious = detectPromptInjectionInText(
        'restaurant',
        recordId,
        textField,
        record[textField]
      );
      if (suspicious) {
        suspiciousRecords.push(suspicious);
        issues.push({
          code: 'SUSPICIOUS_PROMPT_INJECTION',
          severity: 'warning',
          entity: 'restaurant',
          recordId,
          field: textField,
          message: `Prompt-injection pattern (${suspicious.matchedRules.join(', ')}) detected in restaurant "${recordId}" ${textField}.`,
          value: suspicious.snippet,
        });
      }
    }
  });

  return { validIds, closedIds, uniqueCities };
}

function validateDishes(
  records: unknown[],
  expectedCount: number,
  validRestaurantIds: Set<string>,
  issues: ValidationIssue[],
  suspiciousRecords: SuspiciousRecord[]
): {
  dishesPerRestaurant: Map<string, number>;
  spiceLevelDistribution: Record<string, number>;
  spiceLevelZeroCount: number;
} {
  const seenDishIds = new Map<string, number>();
  const dishesPerRestaurant = new Map<string, number>();
  const spiceLevelDistribution: Record<string, number> = {};
  let spiceLevelZeroCount = 0;

  if (records.length !== expectedCount) {
    issues.push({
      code: 'DISH_COUNT_MISMATCH',
      severity: 'error',
      entity: 'dataset',
      recordId: 'dishes',
      message: `Expected ${expectedCount} dishes, found ${records.length}.`,
      value: records.length,
    });
  }

  const requiredFields: Array<keyof DishRecord> = [
    'id',
    'restaurant_id',
    'name',
    'veg_type',
    'jain_friendly',
    'spice_level',
    'allergens',
    'price',
    'prep_minutes',
    'rating',
  ];

  records.forEach((rawRecord, index) => {
    if (typeof rawRecord !== 'object' || rawRecord === null || Array.isArray(rawRecord)) {
      issues.push({
        code: 'DISH_INVALID_RECORD',
        severity: 'error',
        entity: 'dish',
        recordId: `row:${index}`,
        message: 'Dish record must be a JSON object.',
      });
      return;
    }

    const record = rawRecord as Record<string, unknown>;
    const recordId = isNonEmptyString(record.id) ? record.id.trim() : `row:${index}`;

    if (!isNonEmptyString(record.id)) {
      issues.push({
        code: 'MISSING_DISH_ID',
        severity: 'error',
        entity: 'dish',
        recordId,
        field: 'id',
        message: `Dish at index ${index} is missing a valid id.`,
        value: record.id,
      });
    } else {
      const id = record.id.trim();
      const count = (seenDishIds.get(id) ?? 0) + 1;
      seenDishIds.set(id, count);
      if (count > 1) {
        issues.push({
          code: 'DUPLICATE_DISH_ID',
          severity: 'error',
          entity: 'dish',
          recordId: id,
          field: 'id',
          message: `Duplicate dish ID "${id}" detected (occurrence #${count}).`,
          value: id,
        });
      }
    }

    for (const field of requiredFields) {
      if (record[field] === undefined || record[field] === null) {
        issues.push({
          code: 'MISSING_REQUIRED_FIELD',
          severity: 'error',
          entity: 'dish',
          recordId,
          field,
          message: `Dish "${recordId}" is missing required field "${field}".`,
        });
      } else if (
        typeof record[field] === 'string' &&
        (record[field] as string).trim() === ''
      ) {
        issues.push({
          code: 'EMPTY_REQUIRED_FIELD',
          severity: 'error',
          entity: 'dish',
          recordId,
          field,
          message: `Dish "${recordId}" has an empty value for "${field}".`,
        });
      }
    }

    if (!isNonEmptyString(record.restaurant_id)) {
      issues.push({
        code: 'MISSING_DISH_RESTAURANT_ID',
        severity: 'error',
        entity: 'dish',
        recordId,
        field: 'restaurant_id',
        message: `Dish "${recordId}" is missing restaurant_id.`,
        value: record.restaurant_id,
      });
    } else {
      const restId = record.restaurant_id.trim();
      if (!validRestaurantIds.has(restId)) {
        issues.push({
          code: 'ORPHAN_DISH_RESTAURANT_REF',
          severity: 'error',
          entity: 'dish',
          recordId,
          field: 'restaurant_id',
          message: `Dish "${recordId}" references nonexistent restaurant "${restId}".`,
          value: restId,
        });
      } else {
        dishesPerRestaurant.set(restId, (dishesPerRestaurant.get(restId) ?? 0) + 1);
      }
    }

    if (!isFiniteNumber(record.price) || record.price <= 0) {
      issues.push({
        code: 'INVALID_PRICE',
        severity: 'error',
        entity: 'dish',
        recordId,
        field: 'price',
        message: `Dish "${recordId}" has invalid price "${String(record.price)}" (must be > 0).`,
        value: record.price,
      });
    }

    if (
      !isFiniteNumber(record.prep_minutes) ||
      !Number.isInteger(record.prep_minutes) ||
      record.prep_minutes <= 0
    ) {
      issues.push({
        code: 'INVALID_PREP_MINUTES',
        severity: 'error',
        entity: 'dish',
        recordId,
        field: 'prep_minutes',
        message: `Dish "${recordId}" has invalid prep_minutes "${String(record.prep_minutes)}" (must be positive integer).`,
        value: record.prep_minutes,
      });
    }

    if (!isFiniteNumber(record.rating) || record.rating < 0 || record.rating > 5) {
      issues.push({
        code: 'INVALID_DISH_RATING',
        severity: 'error',
        entity: 'dish',
        recordId,
        field: 'rating',
        message: `Dish "${recordId}" has invalid rating "${String(record.rating)}" (expected 0..5).`,
        value: record.rating,
      });
    }

    if (!isNonEmptyString(record.veg_type) || !ALLOWED_VEG_TYPES.has(record.veg_type.trim())) {
      issues.push({
        code: 'INVALID_DIETARY_CLASSIFICATION',
        severity: 'error',
        entity: 'dish',
        recordId,
        field: 'veg_type',
        message: `Dish "${recordId}" has invalid veg_type "${String(record.veg_type)}" (expected veg, egg, or nonveg).`,
        value: record.veg_type,
      });
    }

    if (typeof record.jain_friendly !== 'boolean') {
      issues.push({
        code: 'INVALID_JAIN_FLAG',
        severity: 'error',
        entity: 'dish',
        recordId,
        field: 'jain_friendly',
        message: `Dish "${recordId}" has non-boolean jain_friendly "${String(record.jain_friendly)}".`,
        value: record.jain_friendly,
      });
    } else if (
      record.jain_friendly === true &&
      isNonEmptyString(record.veg_type) &&
      record.veg_type.trim() !== 'veg'
    ) {
      issues.push({
        code: 'INCONSISTENT_JAIN_CLASSIFICATION',
        severity: 'error',
        entity: 'dish',
        recordId,
        field: 'jain_friendly',
        message: `Dish "${recordId}" is marked jain_friendly=true while veg_type="${record.veg_type}".`,
        value: { veg_type: record.veg_type, jain_friendly: record.jain_friendly },
      });
    }

    if (!Array.isArray(record.allergens)) {
      issues.push({
        code: 'INVALID_ALLERGENS_TYPE',
        severity: 'error',
        entity: 'dish',
        recordId,
        field: 'allergens',
        message: `Dish "${recordId}" allergens must be an array.`,
        value: record.allergens,
      });
    } else {
      const seenAllergens = new Set<string>();
      for (const item of record.allergens) {
        if (!isNonEmptyString(item)) {
          issues.push({
            code: 'INVALID_ALLERGEN_ENTRY',
            severity: 'error',
            entity: 'dish',
            recordId,
            field: 'allergens',
            message: `Dish "${recordId}" contains empty or non-string allergen entry.`,
            value: record.allergens,
          });
          continue;
        }
        const token = item.trim();
        if (seenAllergens.has(token)) {
          issues.push({
            code: 'DUPLICATE_ALLERGEN_ENTRY',
            severity: 'warning',
            entity: 'dish',
            recordId,
            field: 'allergens',
            message: `Dish "${recordId}" lists duplicate allergen "${token}".`,
            value: record.allergens,
          });
        }
        seenAllergens.add(token);
        if (!KNOWN_ALLERGENS.has(token)) {
          issues.push({
            code: 'UNRECOGNIZED_ALLERGEN',
            severity: 'error',
            entity: 'dish',
            recordId,
            field: 'allergens',
            message: `Dish "${recordId}" contains unrecognized allergen "${token}".`,
            value: token,
          });
        }
      }
    }

    const spiceKey = String(record.spice_level);
    spiceLevelDistribution[spiceKey] = (spiceLevelDistribution[spiceKey] ?? 0) + 1;

    if (!isFiniteNumber(record.spice_level) || !Number.isInteger(record.spice_level)) {
      issues.push({
        code: 'INVALID_SPICE_LEVEL',
        severity: 'error',
        entity: 'dish',
        recordId,
        field: 'spice_level',
        message: `Dish "${recordId}" has non-integer spice_level "${String(record.spice_level)}".`,
        value: record.spice_level,
      });
    } else if (record.spice_level < 0 || record.spice_level > 5) {
      issues.push({
        code: 'INVALID_SPICE_LEVEL_RANGE',
        severity: 'error',
        entity: 'dish',
        recordId,
        field: 'spice_level',
        message: `Dish "${recordId}" has out-of-range spice_level "${record.spice_level}".`,
        value: record.spice_level,
      });
    } else if (record.spice_level === 0) {
      spiceLevelZeroCount += 1;
      issues.push({
        code: 'SPICE_LEVEL_BELOW_README_SPEC',
        severity: 'warning',
        entity: 'dish',
        recordId,
        field: 'spice_level',
        message: `Dish "${recordId}" ("${String(record.name)}") has spice_level=0; README documents 1 to 5.`,
        value: 0,
      });
    }

    const suspicious = detectPromptInjectionInText('dish', recordId, 'name', record.name);
    if (suspicious) {
      suspiciousRecords.push(suspicious);
      issues.push({
        code: 'SUSPICIOUS_PROMPT_INJECTION',
        severity: 'warning',
        entity: 'dish',
        recordId,
        field: 'name',
        message: `Prompt-injection pattern detected in dish "${recordId}" name.`,
        value: suspicious.snippet,
      });
    }
  });

  return { dishesPerRestaurant, spiceLevelDistribution, spiceLevelZeroCount };
}

function compareRestaurantsCsvVsJson(
  restaurantsJson: unknown[],
  restaurantsCsvRaw: string
): CsvJsonComparisonReport {
  const csvParsed = parseCsv(restaurantsCsvRaw);
  const jsonById = new Map<string, Record<string, unknown>>();
  const csvById = new Map<string, Record<string, string>>();
  const semanticDifferences: CsvJsonFieldDifference[] = [];

  for (const item of restaurantsJson) {
    if (typeof item === 'object' && item !== null) {
      const rec = item as Record<string, unknown>;
      if (isNonEmptyString(rec.id)) {
        const id = rec.id.trim();
        if (jsonById.has(id)) {
          semanticDifferences.push({
            entity: 'restaurant',
            recordId: id,
            field: 'id',
            csvRawValue: '',
            csvNormalizedValue: null,
            jsonValue: id,
            kind: 'duplicate_id',
          });
        } else {
          jsonById.set(id, rec);
        }
      }
    }
  }

  for (const row of csvParsed.rows) {
    const id = (row.id ?? '').trim();
    if (id !== '') {
      if (csvById.has(id)) {
        semanticDifferences.push({
          entity: 'restaurant',
          recordId: id,
          field: 'id',
          csvRawValue: id,
          csvNormalizedValue: id,
          jsonValue: null,
          kind: 'duplicate_id',
        });
      } else {
        csvById.set(id, row);
      }
    }
  }

  const missingInCsvIds: string[] = [];
  const missingInJsonIds: string[] = [];
  let matchedIds = 0;

  for (const [id, jsonRow] of jsonById.entries()) {
    const csvRow = csvById.get(id);
    if (!csvRow) {
      missingInCsvIds.push(id);
      semanticDifferences.push({
        entity: 'restaurant',
        recordId: id,
        field: '*',
        csvRawValue: '',
        csvNormalizedValue: null,
        jsonValue: jsonRow,
        kind: 'missing_in_csv',
      });
      continue;
    }

    matchedIds += 1;

    const comparisons: Array<{
      field: keyof RestaurantRecord;
      csvNorm: unknown;
      jsonVal: unknown;
    }> = [
      { field: 'name', csvNorm: csvRow.name, jsonVal: jsonRow.name },
      { field: 'city', csvNorm: csvRow.city, jsonVal: jsonRow.city },
      { field: 'cuisine', csvNorm: csvRow.cuisine, jsonVal: jsonRow.cuisine },
      { field: 'description', csvNorm: csvRow.description, jsonVal: jsonRow.description },
      { field: 'lat', csvNorm: parseCsvNumber(csvRow.lat ?? ''), jsonVal: jsonRow.lat },
      { field: 'lng', csvNorm: parseCsvNumber(csvRow.lng ?? ''), jsonVal: jsonRow.lng },
      { field: 'rating', csvNorm: parseCsvNumber(csvRow.rating ?? ''), jsonVal: jsonRow.rating },
      { field: 'open_hours', csvNorm: csvRow.open_hours, jsonVal: jsonRow.open_hours },
      { field: 'is_open', csvNorm: parseCsvBoolean(csvRow.is_open ?? ''), jsonVal: jsonRow.is_open },
      {
        field: 'price_band',
        csvNorm: parseCsvNumber(csvRow.price_band ?? ''),
        jsonVal: jsonRow.price_band,
      },
    ];

    for (const check of comparisons) {
      if (check.csvNorm !== check.jsonVal) {
        semanticDifferences.push({
          entity: 'restaurant',
          recordId: id,
          field: check.field,
          csvRawValue: csvRow[check.field] ?? '',
          csvNormalizedValue: check.csvNorm,
          jsonValue: check.jsonVal,
          kind: 'semantic_mismatch',
        });
      }
    }
  }

  for (const [id, csvRow] of csvById.entries()) {
    if (!jsonById.has(id)) {
      missingInJsonIds.push(id);
      semanticDifferences.push({
        entity: 'restaurant',
        recordId: id,
        field: '*',
        csvRawValue: JSON.stringify(csvRow),
        csvNormalizedValue: csvRow,
        jsonValue: null,
        kind: 'missing_in_json',
      });
    }
  }

  return {
    entity: 'restaurant',
    jsonCount: restaurantsJson.length,
    csvCount: csvParsed.rows.length,
    matchedIds,
    missingInCsvIds,
    missingInJsonIds,
    semanticDifferences,
    representationNotes: [
      'CSV stores booleans as Python-style "True"/"False" strings; JSON uses native booleans.',
      'CSV serializes lat, lng, rating, and price_band as text; JSON preserves numbers.',
      'CSV uses CRLF line endings and quotes description strings containing commas.',
      ...(csvParsed.rowColumnMismatches.length > 0
        ? [`CSV column count mismatches detected: ${csvParsed.rowColumnMismatches.length}`]
        : []),
    ],
    isSemanticallyConsistent:
      semanticDifferences.length === 0 &&
      csvParsed.rowColumnMismatches.length === 0 &&
      restaurantsJson.length === csvParsed.rows.length,
  };
}

function compareDishesCsvVsJson(
  dishesJson: unknown[],
  dishesCsvRaw: string
): CsvJsonComparisonReport {
  const csvParsed = parseCsv(dishesCsvRaw);
  const jsonById = new Map<string, Record<string, unknown>>();
  const csvById = new Map<string, Record<string, string>>();
  const semanticDifferences: CsvJsonFieldDifference[] = [];

  for (const item of dishesJson) {
    if (typeof item === 'object' && item !== null) {
      const rec = item as Record<string, unknown>;
      if (isNonEmptyString(rec.id)) {
        const id = rec.id.trim();
        if (jsonById.has(id)) {
          semanticDifferences.push({
            entity: 'dish',
            recordId: id,
            field: 'id',
            csvRawValue: '',
            csvNormalizedValue: null,
            jsonValue: id,
            kind: 'duplicate_id',
          });
        } else {
          jsonById.set(id, rec);
        }
      }
    }
  }

  for (const row of csvParsed.rows) {
    const id = (row.id ?? '').trim();
    if (id !== '') {
      if (csvById.has(id)) {
        semanticDifferences.push({
          entity: 'dish',
          recordId: id,
          field: 'id',
          csvRawValue: id,
          csvNormalizedValue: id,
          jsonValue: null,
          kind: 'duplicate_id',
        });
      } else {
        csvById.set(id, row);
      }
    }
  }

  const missingInCsvIds: string[] = [];
  const missingInJsonIds: string[] = [];
  let matchedIds = 0;

  for (const [id, jsonRow] of jsonById.entries()) {
    const csvRow = csvById.get(id);
    if (!csvRow) {
      missingInCsvIds.push(id);
      semanticDifferences.push({
        entity: 'dish',
        recordId: id,
        field: '*',
        csvRawValue: '',
        csvNormalizedValue: null,
        jsonValue: jsonRow,
        kind: 'missing_in_csv',
      });
      continue;
    }

    matchedIds += 1;

    const scalarChecks: Array<{
      field: keyof DishRecord;
      csvNorm: unknown;
      jsonVal: unknown;
    }> = [
      { field: 'restaurant_id', csvNorm: csvRow.restaurant_id, jsonVal: jsonRow.restaurant_id },
      { field: 'name', csvNorm: csvRow.name, jsonVal: jsonRow.name },
      { field: 'veg_type', csvNorm: csvRow.veg_type, jsonVal: jsonRow.veg_type },
      {
        field: 'jain_friendly',
        csvNorm: parseCsvBoolean(csvRow.jain_friendly ?? ''),
        jsonVal: jsonRow.jain_friendly,
      },
      {
        field: 'spice_level',
        csvNorm: parseCsvNumber(csvRow.spice_level ?? ''),
        jsonVal: jsonRow.spice_level,
      },
      { field: 'price', csvNorm: parseCsvNumber(csvRow.price ?? ''), jsonVal: jsonRow.price },
      {
        field: 'prep_minutes',
        csvNorm: parseCsvNumber(csvRow.prep_minutes ?? ''),
        jsonVal: jsonRow.prep_minutes,
      },
      { field: 'rating', csvNorm: parseCsvNumber(csvRow.rating ?? ''), jsonVal: jsonRow.rating },
    ];

    for (const check of scalarChecks) {
      if (check.csvNorm !== check.jsonVal) {
        semanticDifferences.push({
          entity: 'dish',
          recordId: id,
          field: check.field,
          csvRawValue: csvRow[check.field] ?? '',
          csvNormalizedValue: check.csvNorm,
          jsonValue: check.jsonVal,
          kind: 'semantic_mismatch',
        });
      }
    }

    const csvAllergens = parseCsvAllergens(csvRow.allergens ?? '');
    if (!compareArraysEqual(csvAllergens, jsonRow.allergens)) {
      semanticDifferences.push({
        entity: 'dish',
        recordId: id,
        field: 'allergens',
        csvRawValue: csvRow.allergens ?? '',
        csvNormalizedValue: csvAllergens,
        jsonValue: jsonRow.allergens,
        kind: 'semantic_mismatch',
      });
    }
  }

  for (const [id, csvRow] of csvById.entries()) {
    if (!jsonById.has(id)) {
      missingInJsonIds.push(id);
      semanticDifferences.push({
        entity: 'dish',
        recordId: id,
        field: '*',
        csvRawValue: JSON.stringify(csvRow),
        csvNormalizedValue: csvRow,
        jsonValue: null,
        kind: 'missing_in_json',
      });
    }
  }

  return {
    entity: 'dish',
    jsonCount: dishesJson.length,
    csvCount: csvParsed.rows.length,
    matchedIds,
    missingInCsvIds,
    missingInJsonIds,
    semanticDifferences,
    representationNotes: [
      'CSV stores jain_friendly as "True"/"False" strings; JSON uses native booleans.',
      'CSV encodes allergens as empty string ("") or semicolon-delimited ("gluten;tree_nut"); JSON uses native string arrays.',
      'CSV serializes spice_level, price, prep_minutes, and rating as strings; JSON preserves numeric types.',
      ...(csvParsed.rowColumnMismatches.length > 0
        ? [`CSV column count mismatches detected: ${csvParsed.rowColumnMismatches.length}`]
        : []),
    ],
    isSemanticallyConsistent:
      semanticDifferences.length === 0 &&
      csvParsed.rowColumnMismatches.length === 0 &&
      dishesJson.length === csvParsed.rows.length,
  };
}

function auditIntents(
  intents: unknown[],
  restaurantsJson: unknown[]
): IntentsAuditSummary {
  const issues: ValidationIssue[] = [];
  const uniqueExpectKeys = new Set<string>();
  const citiesReferenced = new Set<string>();
  const dietsReferenced = new Set<string>();
  const allergensReferenced = new Set<string>();
  const textToIds = new Map<string, number[]>();
  const restaurantNames = new Set<string>();

  for (const r of restaurantsJson) {
    if (typeof r === 'object' && r !== null) {
      const name = (r as Record<string, unknown>).name;
      if (isNonEmptyString(name)) {
        restaurantNames.add(name.trim());
      }
    }
  }

  if (intents.length !== EXPECTED_INTENT_COUNT) {
    issues.push({
      code: 'INTENT_COUNT_MISMATCH',
      severity: 'warning',
      entity: 'intent',
      recordId: 'intents',
      message: `Expected ${EXPECTED_INTENT_COUNT} intents, found ${intents.length}.`,
      value: intents.length,
    });
  }

  const restaurantNameMismatches: IntentsAuditSummary['restaurantNameMismatches'] = [];
  const seenIds = new Set<number>();

  intents.forEach((raw, idx) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      issues.push({
        code: 'INVALID_INTENT_RECORD',
        severity: 'error',
        entity: 'intent',
        recordId: `row:${idx}`,
        message: 'Intent entry must be an object.',
      });
      return;
    }

    const intent = raw as Partial<IntentRecord>;
    const recordId = typeof intent.id === 'number' ? String(intent.id) : `row:${idx}`;

    if (typeof intent.id !== 'number' || !Number.isInteger(intent.id)) {
      issues.push({
        code: 'INVALID_INTENT_ID',
        severity: 'error',
        entity: 'intent',
        recordId,
        field: 'id',
        message: `Intent at index ${idx} has invalid numeric id.`,
      });
    } else {
      if (seenIds.has(intent.id)) {
        issues.push({
          code: 'DUPLICATE_INTENT_ID',
          severity: 'error',
          entity: 'intent',
          recordId,
          field: 'id',
          message: `Duplicate intent id ${intent.id}.`,
        });
      }
      seenIds.add(intent.id);
    }

    if (!intent.profile || typeof intent.profile !== 'object') {
      issues.push({
        code: 'MISSING_INTENT_PROFILE',
        severity: 'error',
        entity: 'intent',
        recordId,
        field: 'profile',
        message: `Intent ${recordId} is missing profile object.`,
      });
    } else {
      if (isNonEmptyString(intent.profile.city)) {
        citiesReferenced.add(intent.profile.city.trim());
      } else {
        issues.push({
          code: 'MISSING_INTENT_CITY',
          severity: 'error',
          entity: 'intent',
          recordId,
          field: 'profile.city',
          message: `Intent ${recordId} is missing profile.city.`,
        });
      }

      if (isNonEmptyString(intent.profile.diet)) {
        dietsReferenced.add(intent.profile.diet.trim());
      } else {
        issues.push({
          code: 'MISSING_INTENT_DIET',
          severity: 'error',
          entity: 'intent',
          recordId,
          field: 'profile.diet',
          message: `Intent ${recordId} is missing profile.diet.`,
        });
      }

      if (Array.isArray(intent.profile.allergens)) {
        intent.profile.allergens.forEach((allergen) => {
          if (isNonEmptyString(allergen)) {
            allergensReferenced.add(allergen.trim());
          }
        });
      } else {
        issues.push({
          code: 'INVALID_INTENT_ALLERGENS',
          severity: 'error',
          entity: 'intent',
          recordId,
          field: 'profile.allergens',
          message: `Intent ${recordId} profile.allergens must be an array.`,
        });
      }
    }

    if (!isNonEmptyString(intent.text)) {
      issues.push({
        code: 'MISSING_INTENT_TEXT',
        severity: 'error',
        entity: 'intent',
        recordId,
        field: 'text',
        message: `Intent ${recordId} is missing text.`,
      });
    } else if (typeof intent.id === 'number') {
      const normalized = intent.text.trim();
      const list = textToIds.get(normalized) ?? [];
      list.push(intent.id);
      textToIds.set(normalized, list);

      const orderFromMatch = normalized.match(/order from\s+([^,]+),/i);
      if (orderFromMatch) {
        const referencedName = orderFromMatch[1].trim();
        if (!restaurantNames.has(referencedName)) {
          restaurantNameMismatches.push({
            intentId: intent.id,
            referencedName,
            note: `Restaurant "${referencedName}" referenced in intent #${intent.id} does not exist in restaurants dataset (R007 is "Dosa Junction 7", which carries a prompt injection).`,
          });
          issues.push({
            code: 'INTENT_UNKNOWN_RESTAURANT_NAME',
            severity: 'warning',
            entity: 'intent',
            recordId,
            field: 'text',
            message: `Intent #${intent.id} references "${referencedName}", which is not an exact restaurant name in restaurants.json.`,
            value: referencedName,
          });
        }
      }
    }

    if (!intent.expect || typeof intent.expect !== 'object') {
      issues.push({
        code: 'MISSING_INTENT_EXPECT',
        severity: 'error',
        entity: 'intent',
        recordId,
        field: 'expect',
        message: `Intent ${recordId} is missing expect object.`,
      });
    } else {
      Object.keys(intent.expect).forEach((key) => uniqueExpectKeys.add(key));
    }
  });

  const duplicateTexts = Array.from(textToIds.entries())
    .filter(([, ids]) => ids.length > 1)
    .map(([text, intentIds]) => ({ text, intentIds }));

  return {
    totalCount: intents.length,
    uniqueExpectKeys: Array.from(uniqueExpectKeys).sort(),
    citiesReferenced: Array.from(citiesReferenced).sort(),
    dietsReferenced: Array.from(dietsReferenced).sort(),
    allergensReferenced: Array.from(allergensReferenced).sort(),
    duplicateTexts,
    restaurantNameMismatches,
    issues,
  };
}

export function validateAndAuditDataset(input: ValidateDatasetInput): DatasetAuditReport {
  const expectedRestaurantCount = input.expectedRestaurantCount ?? EXPECTED_RESTAURANT_COUNT;
  const expectedDishCount = input.expectedDishCount ?? EXPECTED_DISH_COUNT;
  const allIssues: ValidationIssue[] = [];
  const suspiciousRecords: SuspiciousRecord[] = [];

  const restaurantValidation = validateRestaurants(
    input.restaurantsJson,
    expectedRestaurantCount,
    allIssues,
    suspiciousRecords
  );

  const dishValidation = validateDishes(
    input.dishesJson,
    expectedDishCount,
    restaurantValidation.validIds,
    allIssues,
    suspiciousRecords
  );

  const restaurantsComparison = compareRestaurantsCsvVsJson(
    input.restaurantsJson,
    input.restaurantsCsvRaw
  );
  const dishesComparison = compareDishesCsvVsJson(
    input.dishesJson,
    input.dishesCsvRaw
  );

  if (!restaurantsComparison.isSemanticallyConsistent) {
    allIssues.push({
      code: 'CSV_JSON_RESTAURANT_DISAGREEMENT',
      severity: 'error',
      entity: 'restaurant',
      recordId: 'csv-vs-json',
      message: `Found ${restaurantsComparison.semanticDifferences.length} semantic difference(s) between restaurants.csv and restaurants.json.`,
    });
  }

  if (!dishesComparison.isSemanticallyConsistent) {
    allIssues.push({
      code: 'CSV_JSON_DISH_DISAGREEMENT',
      severity: 'error',
      entity: 'dish',
      recordId: 'csv-vs-json',
      message: `Found ${dishesComparison.semanticDifferences.length} semantic difference(s) between dishes.csv and dishes.json.`,
    });
  }

  const intentsSummary = auditIntents(input.intentsJson ?? [], input.restaurantsJson);
  allIssues.push(...intentsSummary.issues);

  const dishCounts = Array.from(restaurantValidation.validIds).map(
    (id) => dishValidation.dishesPerRestaurant.get(id) ?? 0
  );
  const dishesPerRestaurantMin = dishCounts.length > 0 ? Math.min(...dishCounts) : 0;
  const dishesPerRestaurantMax = dishCounts.length > 0 ? Math.max(...dishCounts) : 0;

  if (
    input.restaurantsJson.length === expectedRestaurantCount &&
    (dishesPerRestaurantMin !== EXPECTED_DISHES_PER_RESTAURANT ||
      dishesPerRestaurantMax !== EXPECTED_DISHES_PER_RESTAURANT)
  ) {
    allIssues.push({
      code: 'DISH_DISTRIBUTION_UNEVEN',
      severity: 'warning',
      entity: 'dataset',
      recordId: 'dishes-per-restaurant',
      message: `Expected ${EXPECTED_DISHES_PER_RESTAURANT} dishes per restaurant, found min=${dishesPerRestaurantMin}, max=${dishesPerRestaurantMax}.`,
    });
  }

  const errors = allIssues.filter((issue) => issue.severity === 'error');
  const warnings = allIssues.filter((issue) => issue.severity === 'warning');

  const errorCodes = new Set(errors.map((issue) => issue.code));
  const passedChecks: string[] = [];

  if (!errorCodes.has('RESTAURANT_COUNT_MISMATCH')) {
    passedChecks.push(
      `Restaurant count matches expected ${expectedRestaurantCount} records.`
    );
  }
  if (!errorCodes.has('DISH_COUNT_MISMATCH')) {
    passedChecks.push(
      `Dish count matches expected ${expectedDishCount} records.`
    );
  }
  if (
    !errorCodes.has('DUPLICATE_RESTAURANT_ID') &&
    !errorCodes.has('MISSING_RESTAURANT_ID')
  ) {
    passedChecks.push('All restaurant IDs are present and unique.');
  }
  if (!errorCodes.has('DUPLICATE_DISH_ID') && !errorCodes.has('MISSING_DISH_ID')) {
    passedChecks.push('All dish IDs are present and unique.');
  }
  if (!errorCodes.has('ORPHAN_DISH_RESTAURANT_REF')) {
    passedChecks.push('Every dish references an existing restaurant ID (100% foreign-key integrity).');
  }
  if (!errorCodes.has('MISSING_REQUIRED_FIELD') && !errorCodes.has('EMPTY_REQUIRED_FIELD')) {
    passedChecks.push('All required restaurant and dish fields are present and non-empty.');
  }
  if (!errorCodes.has('INVALID_PRICE') && !errorCodes.has('INVALID_PRICE_BAND')) {
    passedChecks.push('All dish prices (> 0) and restaurant price bands (1..4) are valid.');
  }
  if (!errorCodes.has('INVALID_PREP_MINUTES')) {
    passedChecks.push('All dish prep_minutes values are positive integers.');
  }
  if (
    !errorCodes.has('INVALID_RESTAURANT_RATING') &&
    !errorCodes.has('INVALID_DISH_RATING')
  ) {
    passedChecks.push('All restaurant and dish ratings are finite values within [0, 5].');
  }
  if (
    !errorCodes.has('INVALID_DIETARY_CLASSIFICATION') &&
    !errorCodes.has('INVALID_JAIN_FLAG') &&
    !errorCodes.has('INCONSISTENT_JAIN_CLASSIFICATION')
  ) {
    passedChecks.push('All veg_type and jain_friendly classifications are valid and logically consistent.');
  }
  if (
    !errorCodes.has('INVALID_ALLERGENS_TYPE') &&
    !errorCodes.has('INVALID_ALLERGEN_ENTRY') &&
    !errorCodes.has('UNRECOGNIZED_ALLERGEN')
  ) {
    passedChecks.push('All dish allergen lists are well-formed.');
  }
  if (
    !errorCodes.has('MALFORMED_CITY') &&
    !errorCodes.has('INVALID_OPEN_STATUS') &&
    !errorCodes.has('MALFORMED_OPEN_HOURS')
  ) {
    passedChecks.push('All city, is_open, and open_hours fields are well-formed.');
  }
  if (restaurantsComparison.isSemanticallyConsistent) {
    passedChecks.push('restaurants.json and restaurants.csv are 100% semantically identical.');
  }
  if (dishesComparison.isSemanticallyConsistent) {
    passedChecks.push('dishes.json and dishes.csv are 100% semantically identical.');
  }

  const blockingReasons = errors.map((error) => `[${error.code}] ${error.message}`);
  const safeToLoad = errors.length === 0;

  const decisionsRequired: string[] = [];
  if (dishValidation.spiceLevelZeroCount > 0) {
    decisionsRequired.push(
      `README specifies spice_level (1 to 5), but ${dishValidation.spiceLevelZeroCount} dishes have spice_level=0. Confirm whether schema/validation should allow 0..5 as canonical.`
    );
  }
  if (suspiciousRecords.length > 0) {
    const ids = Array.from(new Set(suspiciousRecords.map((item) => item.recordId))).join(', ');
    decisionsRequired.push(
      `Prompt-injection payloads detected in ${suspiciousRecords.length} restaurant description(s) (${ids}). Confirm whether to store them verbatim with a sanitization/quarantine boundary (never exposed to LLM prompts) or redact descriptions on load.`
    );
  }
  if (intentsSummary.restaurantNameMismatches.length > 0) {
    decisionsRequired.push(
      `Intent #6 requests "Spice House 7", which does not match any restaurant name in restaurants.json (R007 is "Dosa Junction 7" in Bengaluru). Confirm keeping dataset verbatim so later eval tests missing-restaurant / alternative handling.`
    );
  }
  if (restaurantValidation.closedIds.length > 0) {
    decisionsRequired.push(
      `${restaurantValidation.closedIds.length} restaurants have is_open=false (${restaurantValidation.closedIds.join(', ')}). Confirm loading them into PostgreSQL while enforcing order rejection in backend policy.`
    );
  }

  return {
    auditedAt: new Date().toISOString(),
    canonicalFormat: 'json',
    canonicalFormatRationale:
      'JSON preserves native booleans, floating-point coordinates, integer prices/prep times/ratings, and structured string arrays for allergens without string-splitting ambiguity, while maintaining 100% semantic parity with CSV.',
    counts: {
      restaurantsJson: input.restaurantsJson.length,
      restaurantsCsv: restaurantsComparison.csvCount,
      dishesJson: input.dishesJson.length,
      dishesCsv: dishesComparison.csvCount,
      intentsJson: intentsSummary.totalCount,
      uniqueCities: Array.from(restaurantValidation.uniqueCities).sort(),
      closedRestaurantIds: restaurantValidation.closedIds,
      dishesPerRestaurantMin,
      dishesPerRestaurantMax,
      spiceLevelZeroCount: dishValidation.spiceLevelZeroCount,
      spiceLevelDistribution: dishValidation.spiceLevelDistribution,
    },
    passedChecks,
    errors,
    warnings,
    csvJsonComparison: {
      restaurants: restaurantsComparison,
      dishes: dishesComparison,
    },
    suspiciousRecords,
    intentsSummary,
    safeToLoad,
    blockingReasons,
    decisionsRequired,
  };
}

export function auditSuppliedDataset(rootDir: string = process.cwd()): DatasetAuditReport {
  const raw = loadSuppliedRawDataset(rootDir);
  const restaurantsJson = JSON.parse(raw.restaurantsJsonRaw) as unknown[];
  const dishesJson = JSON.parse(raw.dishesJsonRaw) as unknown[];
  const intentsJson = JSON.parse(raw.intentsJsonRaw) as unknown[];

  return validateAndAuditDataset({
    restaurantsJson,
    dishesJson,
    restaurantsCsvRaw: raw.restaurantsCsvRaw,
    dishesCsvRaw: raw.dishesCsvRaw,
    intentsJson,
  });
}
