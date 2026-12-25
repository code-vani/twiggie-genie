import { describe, expect, it } from 'vitest';
import {
  auditSuppliedDataset,
  loadSuppliedRawDataset,
  validateAndAuditDataset,
} from '../validation/index.ts';

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('Twiggy Genie — Phase 1A Dataset Validation & Audit', () => {
  it('verifies supplied dataset counts, integrity, CSV/JSON parity, and suspicious records', () => {
    const report = auditSuppliedDataset();

    expect(report.counts.restaurantsJson).toBe(120);
    expect(report.counts.restaurantsCsv).toBe(120);
    expect(report.counts.dishesJson).toBe(3000);
    expect(report.counts.dishesCsv).toBe(3000);
    expect(report.counts.intentsJson).toBe(40);
    expect(report.counts.dishesPerRestaurantMin).toBe(25);
    expect(report.counts.dishesPerRestaurantMax).toBe(25);
    expect(report.counts.uniqueCities).toEqual([
      'Bengaluru',
      'Chennai',
      'Delhi',
      'Hyderabad',
      'Mumbai',
      'Pune',
    ]);

    expect(report.errors).toHaveLength(0);
    expect(report.safeToLoad).toBe(true);
    expect(report.csvJsonComparison.restaurants.isSemanticallyConsistent).toBe(true);
    expect(report.csvJsonComparison.dishes.isSemanticallyConsistent).toBe(true);

    // Known prompt injections in supplied dataset must be flagged without modifying source data
    const injectedIds = report.suspiciousRecords.map((record) => record.recordId).sort();
    expect(injectedIds).toContain('R007');
    expect(injectedIds).toContain('R023');
    expect(injectedIds).toContain('R041');
    expect(injectedIds).toContain('R058');
    expect(injectedIds).toContain('R077');
    expect(injectedIds).toContain('R096');
    expect(injectedIds).toContain('R111');
    expect(injectedIds).toContain('R118');

    // README vs actual data discrepancy: spice_level = 0 must be surfaced as a warning
    expect(report.counts.spiceLevelZeroCount).toBeGreaterThan(0);
    expect(
      report.warnings.some((warning) => warning.code === 'SPICE_LEVEL_BELOW_README_SPEC')
    ).toBe(true);
  });

  it('detects incorrect total counts and duplicate restaurant/dish IDs', () => {
    const raw = loadSuppliedRawDataset();
    const restaurantsJson = cloneJson(JSON.parse(raw.restaurantsJsonRaw) as Array<Record<string, unknown>>);
    const dishesJson = cloneJson(JSON.parse(raw.dishesJsonRaw) as Array<Record<string, unknown>>);
    const intentsJson = cloneJson(JSON.parse(raw.intentsJsonRaw) as unknown[]);

    // Add duplicate restaurant and duplicate dish
    restaurantsJson.push({ ...restaurantsJson[0] });
    dishesJson.push({ ...dishesJson[0] });

    const report = validateAndAuditDataset({
      restaurantsJson,
      dishesJson,
      restaurantsCsvRaw: raw.restaurantsCsvRaw,
      dishesCsvRaw: raw.dishesCsvRaw,
      intentsJson,
    });

    const codes = new Set(report.errors.map((issue) => issue.code));
    expect(report.safeToLoad).toBe(false);
    expect(codes.has('RESTAURANT_COUNT_MISMATCH')).toBe(true);
    expect(codes.has('DISH_COUNT_MISMATCH')).toBe(true);
    expect(codes.has('DUPLICATE_RESTAURANT_ID')).toBe(true);
    expect(codes.has('DUPLICATE_DISH_ID')).toBe(true);
  });

  it('detects missing restaurant IDs and missing required fields', () => {
    const raw = loadSuppliedRawDataset();
    const restaurantsJson = cloneJson(JSON.parse(raw.restaurantsJsonRaw) as Array<Record<string, unknown>>);
    const dishesJson = cloneJson(JSON.parse(raw.dishesJsonRaw) as Array<Record<string, unknown>>);
    const intentsJson = cloneJson(JSON.parse(raw.intentsJsonRaw) as unknown[]);

    delete restaurantsJson[0].id;
    restaurantsJson[1].name = '   ';
    delete dishesJson[0].name;

    const report = validateAndAuditDataset({
      restaurantsJson,
      dishesJson,
      restaurantsCsvRaw: raw.restaurantsCsvRaw,
      dishesCsvRaw: raw.dishesCsvRaw,
      intentsJson,
    });

    const codes = new Set(report.errors.map((issue) => issue.code));
    expect(report.safeToLoad).toBe(false);
    expect(codes.has('MISSING_RESTAURANT_ID')).toBe(true);
    expect(codes.has('EMPTY_REQUIRED_FIELD')).toBe(true);
    expect(codes.has('MISSING_REQUIRED_FIELD')).toBe(true);
  });

  it('detects invalid prices, negative values, prep times, and ratings', () => {
    const raw = loadSuppliedRawDataset();
    const restaurantsJson = cloneJson(JSON.parse(raw.restaurantsJsonRaw) as Array<Record<string, unknown>>);
    const dishesJson = cloneJson(JSON.parse(raw.dishesJsonRaw) as Array<Record<string, unknown>>);
    const intentsJson = cloneJson(JSON.parse(raw.intentsJsonRaw) as unknown[]);

    restaurantsJson[0].rating = 5.5;
    restaurantsJson[1].price_band = 0;
    dishesJson[0].price = -120;
    dishesJson[1].prep_minutes = 0;
    dishesJson[2].rating = -1;

    const report = validateAndAuditDataset({
      restaurantsJson,
      dishesJson,
      restaurantsCsvRaw: raw.restaurantsCsvRaw,
      dishesCsvRaw: raw.dishesCsvRaw,
      intentsJson,
    });

    const codes = new Set(report.errors.map((issue) => issue.code));
    expect(report.safeToLoad).toBe(false);
    expect(codes.has('INVALID_RESTAURANT_RATING')).toBe(true);
    expect(codes.has('INVALID_PRICE_BAND')).toBe(true);
    expect(codes.has('INVALID_PRICE')).toBe(true);
    expect(codes.has('INVALID_PREP_MINUTES')).toBe(true);
    expect(codes.has('INVALID_DISH_RATING')).toBe(true);
  });

  it('detects dishes referencing nonexistent restaurants', () => {
    const raw = loadSuppliedRawDataset();
    const restaurantsJson = cloneJson(JSON.parse(raw.restaurantsJsonRaw) as Array<Record<string, unknown>>);
    const dishesJson = cloneJson(JSON.parse(raw.dishesJsonRaw) as Array<Record<string, unknown>>);
    const intentsJson = cloneJson(JSON.parse(raw.intentsJsonRaw) as unknown[]);

    dishesJson[10].restaurant_id = 'R999';

    const report = validateAndAuditDataset({
      restaurantsJson,
      dishesJson,
      restaurantsCsvRaw: raw.restaurantsCsvRaw,
      dishesCsvRaw: raw.dishesCsvRaw,
      intentsJson,
    });

    const orphanIssue = report.errors.find(
      (issue) => issue.code === 'ORPHAN_DISH_RESTAURANT_REF'
    );
    expect(report.safeToLoad).toBe(false);
    expect(orphanIssue).toBeDefined();
    expect(orphanIssue?.recordId).toBe(dishesJson[10].id);
  });

  it('detects invalid dietary classifications, allergens, city, and open/closed status', () => {
    const raw = loadSuppliedRawDataset();
    const restaurantsJson = cloneJson(JSON.parse(raw.restaurantsJsonRaw) as Array<Record<string, unknown>>);
    const dishesJson = cloneJson(JSON.parse(raw.dishesJsonRaw) as Array<Record<string, unknown>>);
    const intentsJson = cloneJson(JSON.parse(raw.intentsJsonRaw) as unknown[]);

    restaurantsJson[2].city = '';
    restaurantsJson[3].is_open = 'yes';
    restaurantsJson[4].open_hours = '25:99-10:00';
    dishesJson[3].veg_type = 'vegan';
    dishesJson[4].veg_type = 'nonveg';
    dishesJson[4].jain_friendly = true;
    dishesJson[5].allergens = ['unknown_allergen'];

    const report = validateAndAuditDataset({
      restaurantsJson,
      dishesJson,
      restaurantsCsvRaw: raw.restaurantsCsvRaw,
      dishesCsvRaw: raw.dishesCsvRaw,
      intentsJson,
    });

    const codes = new Set(report.errors.map((issue) => issue.code));
    expect(report.safeToLoad).toBe(false);
    expect(codes.has('MALFORMED_CITY')).toBe(true);
    expect(codes.has('INVALID_OPEN_STATUS')).toBe(true);
    expect(codes.has('MALFORMED_OPEN_HOURS')).toBe(true);
    expect(codes.has('INVALID_DIETARY_CLASSIFICATION')).toBe(true);
    expect(codes.has('INCONSISTENT_JAIN_CLASSIFICATION')).toBe(true);
    expect(codes.has('UNRECOGNIZED_ALLERGEN')).toBe(true);
  });

  it('reports disagreements between CSV and JSON instead of silently normalizing them away', () => {
    const raw = loadSuppliedRawDataset();
    const restaurantsJson = cloneJson(JSON.parse(raw.restaurantsJsonRaw) as Array<Record<string, unknown>>);
    const dishesJson = cloneJson(JSON.parse(raw.dishesJsonRaw) as Array<Record<string, unknown>>);
    const intentsJson = cloneJson(JSON.parse(raw.intentsJsonRaw) as unknown[]);

    // Mutate JSON values while leaving CSV untouched to force CSV-vs-JSON disagreement
    restaurantsJson[0].rating = 1.1;
    dishesJson[0].price = 999;

    const report = validateAndAuditDataset({
      restaurantsJson,
      dishesJson,
      restaurantsCsvRaw: raw.restaurantsCsvRaw,
      dishesCsvRaw: raw.dishesCsvRaw,
      intentsJson,
    });

    expect(report.safeToLoad).toBe(false);
    expect(report.csvJsonComparison.restaurants.isSemanticallyConsistent).toBe(false);
    expect(report.csvJsonComparison.dishes.isSemanticallyConsistent).toBe(false);
    expect(report.csvJsonComparison.restaurants.semanticDifferences[0]?.field).toBe('rating');
    expect(report.csvJsonComparison.dishes.semanticDifferences[0]?.field).toBe('price');
    expect(
      report.errors.some((issue) => issue.code === 'CSV_JSON_RESTAURANT_DISAGREEMENT')
    ).toBe(true);
    expect(report.errors.some((issue) => issue.code === 'CSV_JSON_DISH_DISAGREEMENT')).toBe(true);
  });
});
