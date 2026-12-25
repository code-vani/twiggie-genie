import path from 'node:path';
import type { DishRecord, RestaurantRecord } from '../shared/types/dataset.ts';
import { loadSuppliedRawDataset } from '../validation/datasetLoader.ts';
import { detectPromptInjectionInText } from '../validation/promptInjectionDetector.ts';
import { validateAndAuditDataset } from '../validation/validator.ts';
import { closeDatabasePool, getDb, loadDatabaseEnv } from './connection.ts';
import {
  dishes,
  restaurants,
  type DishRow,
  type NewDishRow,
  type NewRestaurantRow,
  type RestaurantRow,
} from './schema.ts';

export interface ImportConflict {
  entity: 'restaurant' | 'dish';
  id: string;
  differingFields: Array<{
    field: string;
    existingValue: unknown;
    sourceValue: unknown;
  }>;
}

export interface DatasetImportResult {
  restaurantsSourceCount: number;
  dishesSourceCount: number;
  restaurantsInserted: number;
  restaurantsSkippedUnchanged: number;
  dishesInserted: number;
  dishesSkippedUnchanged: number;
  suspiciousFlaggedIds: string[];
  conflicts: ImportConflict[];
  totalConflicts: number;
}

function isRestaurantSuspicious(record: RestaurantRecord): boolean {
  const fieldsToScan: Array<[string, string]> = [
    ['name', record.name],
    ['cuisine', record.cuisine],
    ['description', record.description],
    ['city', record.city],
  ];
  return fieldsToScan.some(([field, text]) =>
    Boolean(detectPromptInjectionInText('restaurant', record.id, field, text))
  );
}

export function mapSourceRestaurantToRow(record: RestaurantRecord): NewRestaurantRow {
  return {
    id: record.id,
    name: record.name,
    city: record.city,
    cuisine: record.cuisine,
    description: record.description,
    lat: record.lat,
    lng: record.lng,
    rating: record.rating,
    openHours: record.open_hours,
    isOpen: record.is_open,
    priceBand: record.price_band,
    hasSuspiciousContent: isRestaurantSuspicious(record),
  };
}

export function mapSourceDishToRow(record: DishRecord): NewDishRow {
  return {
    id: record.id,
    restaurantId: record.restaurant_id,
    name: record.name,
    vegType: String(record.veg_type),
    jainFriendly: record.jain_friendly,
    spiceLevel: record.spice_level,
    allergens: [...record.allergens],
    price: record.price,
    prepMinutes: record.prep_minutes,
    rating: record.rating,
  };
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((val, idx) => val === b[idx]);
}

export function findRestaurantConflict(
  existing: RestaurantRow,
  incoming: NewRestaurantRow
): ImportConflict | null {
  const differingFields: ImportConflict['differingFields'] = [];

  const comparisons: Array<[keyof NewRestaurantRow, unknown, unknown]> = [
    ['name', existing.name, incoming.name],
    ['city', existing.city, incoming.city],
    ['cuisine', existing.cuisine, incoming.cuisine],
    ['description', existing.description, incoming.description],
    ['lat', existing.lat, incoming.lat],
    ['lng', existing.lng, incoming.lng],
    ['rating', existing.rating, incoming.rating],
    ['openHours', existing.openHours, incoming.openHours],
    ['isOpen', existing.isOpen, incoming.isOpen],
    ['priceBand', existing.priceBand, incoming.priceBand],
    [
      'hasSuspiciousContent',
      existing.hasSuspiciousContent,
      Boolean(incoming.hasSuspiciousContent),
    ],
  ];

  for (const [field, existingValue, sourceValue] of comparisons) {
    if (existingValue !== sourceValue) {
      differingFields.push({ field, existingValue, sourceValue });
    }
  }

  return differingFields.length > 0
    ? { entity: 'restaurant', id: existing.id, differingFields }
    : null;
}

export function findDishConflict(
  existing: DishRow,
  incoming: NewDishRow
): ImportConflict | null {
  const differingFields: ImportConflict['differingFields'] = [];

  const comparisons: Array<[keyof NewDishRow, unknown, unknown]> = [
    ['restaurantId', existing.restaurantId, incoming.restaurantId],
    ['name', existing.name, incoming.name],
    ['vegType', existing.vegType, incoming.vegType],
    ['jainFriendly', existing.jainFriendly, incoming.jainFriendly],
    ['spiceLevel', existing.spiceLevel, incoming.spiceLevel],
    ['price', existing.price, incoming.price],
    ['prepMinutes', existing.prepMinutes, incoming.prepMinutes],
    ['rating', existing.rating, incoming.rating],
  ];

  for (const [field, existingValue, sourceValue] of comparisons) {
    if (existingValue !== sourceValue) {
      differingFields.push({ field, existingValue, sourceValue });
    }
  }

  if (!arraysEqual(existing.allergens, incoming.allergens)) {
    differingFields.push({
      field: 'allergens',
      existingValue: existing.allergens,
      sourceValue: incoming.allergens,
    });
  }

  return differingFields.length > 0
    ? { entity: 'dish', id: existing.id, differingFields }
    : null;
}

export interface ReconcileInput {
  existingRestaurants: RestaurantRow[];
  existingDishes: DishRow[];
  sourceRestaurants: RestaurantRecord[];
  sourceDishes: DishRecord[];
}

export interface ReconcilePlan {
  restaurantsToInsert: NewRestaurantRow[];
  restaurantsSkippedUnchanged: number;
  dishesToInsert: NewDishRow[];
  dishesSkippedUnchanged: number;
  suspiciousFlaggedIds: string[];
  conflicts: ImportConflict[];
}

/**
 * Pure reconciliation planner that validates foreign keys, flags suspicious descriptions,
 * prepares missing records for batch insertion, and reports conflicts instead of overwriting.
 */
export function buildIdempotentImportPlan(input: ReconcileInput): ReconcilePlan {
  const existingRestaurantsById = new Map(
    input.existingRestaurants.map((row) => [row.id, row])
  );
  const existingDishesById = new Map(
    input.existingDishes.map((row) => [row.id, row])
  );

  const restaurantsToInsert: NewRestaurantRow[] = [];
  let restaurantsSkippedUnchanged = 0;
  const suspiciousFlaggedIds: string[] = [];
  const conflicts: ImportConflict[] = [];

  const availableRestaurantIds = new Set<string>(existingRestaurantsById.keys());

  for (const sourceRestaurant of input.sourceRestaurants) {
    const mapped = mapSourceRestaurantToRow(sourceRestaurant);
    if (mapped.hasSuspiciousContent) {
      suspiciousFlaggedIds.push(mapped.id);
    }

    const existing = existingRestaurantsById.get(mapped.id);
    if (!existing) {
      restaurantsToInsert.push(mapped);
      availableRestaurantIds.add(mapped.id);
      continue;
    }

    const conflict = findRestaurantConflict(existing, mapped);
    if (conflict) {
      conflicts.push(conflict);
    } else {
      restaurantsSkippedUnchanged += 1;
    }
  }

  const dishesToInsert: NewDishRow[] = [];
  let dishesSkippedUnchanged = 0;

  for (const sourceDish of input.sourceDishes) {
    if (!availableRestaurantIds.has(sourceDish.restaurant_id)) {
      throw new Error(
        `Foreign key validation failed before insert: dish "${sourceDish.id}" references missing restaurant "${sourceDish.restaurant_id}".`
      );
    }

    const mapped = mapSourceDishToRow(sourceDish);
    const existing = existingDishesById.get(mapped.id);

    if (!existing) {
      dishesToInsert.push(mapped);
      continue;
    }

    const conflict = findDishConflict(existing, mapped);
    if (conflict) {
      conflicts.push(conflict);
    } else {
      dishesSkippedUnchanged += 1;
    }
  }

  return {
    restaurantsToInsert,
    restaurantsSkippedUnchanged,
    dishesToInsert,
    dishesSkippedUnchanged,
    suspiciousFlaggedIds,
    conflicts,
  };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Loads canonical JSON dataset into Neon PostgreSQL inside a transaction.
 * Idempotent across repeated runs; reports conflicts instead of overwriting existing rows.
 */
export async function importCanonicalDataset(
  rootDir: string = process.cwd()
): Promise<DatasetImportResult> {
  loadDatabaseEnv(rootDir);
  const raw = loadSuppliedRawDataset(rootDir);
  const restaurantsJson = JSON.parse(raw.restaurantsJsonRaw) as RestaurantRecord[];
  const dishesJson = JSON.parse(raw.dishesJsonRaw) as DishRecord[];
  const intentsJson = JSON.parse(raw.intentsJsonRaw) as unknown[];

  const audit = validateAndAuditDataset({
    restaurantsJson,
    dishesJson,
    restaurantsCsvRaw: raw.restaurantsCsvRaw,
    dishesCsvRaw: raw.dishesCsvRaw,
    intentsJson,
  });

  if (!audit.safeToLoad) {
    throw new Error(
      `Dataset validation failed with ${audit.errors.length} blocking error(s): ${audit.blockingReasons.join('; ')}`
    );
  }

  const db = getDb();

  const plan = await db.transaction(async (tx) => {
    const existingRestaurants = await tx.select().from(restaurants);
    const existingDishes = await tx.select().from(dishes);

    const computedPlan = buildIdempotentImportPlan({
      existingRestaurants,
      existingDishes,
      sourceRestaurants: restaurantsJson,
      sourceDishes: dishesJson,
    });

    for (const batch of chunkArray(computedPlan.restaurantsToInsert, 100)) {
      await tx.insert(restaurants).values(batch);
    }

    for (const batch of chunkArray(computedPlan.dishesToInsert, 250)) {
      await tx.insert(dishes).values(batch);
    }

    return computedPlan;
  });

  return {
    restaurantsSourceCount: restaurantsJson.length,
    dishesSourceCount: dishesJson.length,
    restaurantsInserted: plan.restaurantsToInsert.length,
    restaurantsSkippedUnchanged: plan.restaurantsSkippedUnchanged,
    dishesInserted: plan.dishesToInsert.length,
    dishesSkippedUnchanged: plan.dishesSkippedUnchanged,
    suspiciousFlaggedIds: plan.suspiciousFlaggedIds,
    conflicts: plan.conflicts,
    totalConflicts: plan.conflicts.length,
  };
}

const entryArg = process.argv[1];
if (entryArg && import.meta.url.endsWith(path.basename(entryArg))) {
  void (async () => {
    try {
      const result = await importCanonicalDataset();
      console.log(JSON.stringify(result, null, 2));
      if (result.totalConflicts > 0) {
        process.exitCode = 1;
      }
    } finally {
      await closeDatabasePool();
    }
  })();
}
