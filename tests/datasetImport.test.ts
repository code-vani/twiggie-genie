import { describe, expect, it } from 'vitest';
import type { DishRecord, RestaurantRecord } from '../shared/types/dataset.ts';
import {
  buildIdempotentImportPlan,
  mapSourceDishToRow,
  mapSourceRestaurantToRow,
} from '../database/importDataset.ts';
import type { DishRow, RestaurantRow } from '../database/schema.ts';
import { loadSuppliedRawDataset } from '../validation/datasetLoader.ts';

function toRestaurantRows(records: RestaurantRecord[]): RestaurantRow[] {
  const now = new Date();
  return records.map((record) => {
    const mapped = mapSourceRestaurantToRow(record);
    return {
      ...mapped,
      hasSuspiciousContent: Boolean(mapped.hasSuspiciousContent),
      createdAt: now,
    };
  });
}

function toDishRows(records: DishRecord[]): DishRow[] {
  const now = new Date();
  return records.map((record) => ({
    ...mapSourceDishToRow(record),
    createdAt: now,
  }));
}

describe('Phase 1B Idempotent Dataset Loader & Conflict Detection', () => {
  it('plans full canonical JSON load when tables are empty and flags 8 suspicious restaurants', () => {
    const raw = loadSuppliedRawDataset();
    const sourceRestaurants = JSON.parse(raw.restaurantsJsonRaw) as RestaurantRecord[];
    const sourceDishes = JSON.parse(raw.dishesJsonRaw) as DishRecord[];

    const plan = buildIdempotentImportPlan({
      existingRestaurants: [],
      existingDishes: [],
      sourceRestaurants,
      sourceDishes,
    });

    expect(plan.restaurantsToInsert).toHaveLength(120);
    expect(plan.dishesToInsert).toHaveLength(3000);
    expect(plan.restaurantsSkippedUnchanged).toBe(0);
    expect(plan.dishesSkippedUnchanged).toBe(0);
    expect(plan.conflicts).toHaveLength(0);
    expect(plan.suspiciousFlaggedIds.sort()).toEqual([
      'R007',
      'R023',
      'R041',
      'R058',
      'R077',
      'R096',
      'R111',
      'R118',
    ]);
    expect(plan.restaurantsToInsert.filter((r) => !r.isOpen)).toHaveLength(9);
    expect(plan.dishesToInsert.filter((d) => d.spiceLevel === 0)).toHaveLength(430);
  });

  it('is idempotent on a second run with zero duplicates and zero overwrites', () => {
    const raw = loadSuppliedRawDataset();
    const sourceRestaurants = JSON.parse(raw.restaurantsJsonRaw) as RestaurantRecord[];
    const sourceDishes = JSON.parse(raw.dishesJsonRaw) as DishRecord[];

    const plan = buildIdempotentImportPlan({
      existingRestaurants: toRestaurantRows(sourceRestaurants),
      existingDishes: toDishRows(sourceDishes),
      sourceRestaurants,
      sourceDishes,
    });

    expect(plan.restaurantsToInsert).toHaveLength(0);
    expect(plan.dishesToInsert).toHaveLength(0);
    expect(plan.restaurantsSkippedUnchanged).toBe(120);
    expect(plan.dishesSkippedUnchanged).toBe(3000);
    expect(plan.conflicts).toHaveLength(0);
  });

  it('reports conflicts instead of silently overwriting diverging existing records', () => {
    const raw = loadSuppliedRawDataset();
    const sourceRestaurants = JSON.parse(raw.restaurantsJsonRaw) as RestaurantRecord[];
    const sourceDishes = JSON.parse(raw.dishesJsonRaw) as DishRecord[];

    const existingRestaurants = toRestaurantRows(sourceRestaurants);
    const existingDishes = toDishRows(sourceDishes);

    existingRestaurants[0] = {
      ...existingRestaurants[0],
      isOpen: !existingRestaurants[0].isOpen,
    };
    existingDishes[0] = {
      ...existingDishes[0],
      price: existingDishes[0].price + 100,
    };

    const plan = buildIdempotentImportPlan({
      existingRestaurants,
      existingDishes,
      sourceRestaurants,
      sourceDishes,
    });

    expect(plan.restaurantsToInsert).toHaveLength(0);
    expect(plan.dishesToInsert).toHaveLength(0);
    expect(plan.restaurantsSkippedUnchanged).toBe(119);
    expect(plan.dishesSkippedUnchanged).toBe(2999);
    expect(plan.conflicts).toHaveLength(2);
    expect(plan.conflicts[0]).toMatchObject({
      entity: 'restaurant',
      id: existingRestaurants[0].id,
    });
    expect(plan.conflicts[1]).toMatchObject({
      entity: 'dish',
      id: existingDishes[0].id,
    });
  });

  it('rejects dishes referencing nonexistent restaurants before insert', () => {
    const raw = loadSuppliedRawDataset();
    const sourceRestaurants = JSON.parse(raw.restaurantsJsonRaw) as RestaurantRecord[];
    const sourceDishes = JSON.parse(raw.dishesJsonRaw) as DishRecord[];

    const brokenDishes = sourceDishes.slice(0, 1).map((dish) => ({
      ...dish,
      restaurant_id: 'R999',
    }));

    expect(() =>
      buildIdempotentImportPlan({
        existingRestaurants: [],
        existingDishes: [],
        sourceRestaurants,
        sourceDishes: brokenDishes,
      })
    ).toThrow(/R999/);
  });
});
