import path from 'node:path';
import { closeDatabasePool, getPool, loadDatabaseEnv } from './connection.ts';

export interface DatasetSqlVerificationResult {
  totalRestaurants: number;
  totalDishes: number;
  restaurantsByCity: Array<{ city: string; count: number }>;
  closedRestaurants: {
    count: number;
    ids: string[];
  };
  suspiciousRestaurants: {
    count: number;
    ids: string[];
  };
  dishesPerRestaurant: {
    min: number;
    max: number;
    restaurantsWithUnexpectedCount: Array<{ restaurantId: string; count: number }>;
  };
  spiceLevelZeroDishCount: number;
  duplicateRestaurantIds: Array<{ id: string; count: number }>;
  duplicateDishIds: Array<{ id: string; count: number }>;
  orphanDishReferencesCount: number;
}

/**
 * Executes read-only SQL verification queries directly against Neon PostgreSQL.
 */
export async function verifyImportedDatasetSql(
  rootDir: string = process.cwd()
): Promise<DatasetSqlVerificationResult> {
  loadDatabaseEnv(rootDir);
  const pool = getPool();

  const [
    totalRestaurantsRes,
    totalDishesRes,
    byCityRes,
    closedRes,
    suspiciousRes,
    dishesPerRestaurantRes,
    spiceZeroRes,
    dupRestaurantsRes,
    dupDishesRes,
    orphanDishesRes,
  ] = await Promise.all([
    pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM restaurants'),
    pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM dishes'),
    pool.query<{ city: string; count: string }>(
      'SELECT city, COUNT(*)::text AS count FROM restaurants GROUP BY city ORDER BY city ASC'
    ),
    pool.query<{ id: string }>(
      'SELECT id FROM restaurants WHERE is_open = false ORDER BY id ASC'
    ),
    pool.query<{ id: string }>(
      'SELECT id FROM restaurants WHERE has_suspicious_content = true ORDER BY id ASC'
    ),
    pool.query<{ restaurant_id: string; count: string }>(
      `SELECT r.id AS restaurant_id, COUNT(d.id)::text AS count
       FROM restaurants r
       LEFT JOIN dishes d ON d.restaurant_id = r.id
       GROUP BY r.id
       ORDER BY r.id ASC`
    ),
    pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM dishes WHERE spice_level = 0'
    ),
    pool.query<{ id: string; count: string }>(
      'SELECT id, COUNT(*)::text AS count FROM restaurants GROUP BY id HAVING COUNT(*) > 1'
    ),
    pool.query<{ id: string; count: string }>(
      'SELECT id, COUNT(*)::text AS count FROM dishes GROUP BY id HAVING COUNT(*) > 1'
    ),
    pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM dishes d
       LEFT JOIN restaurants r ON d.restaurant_id = r.id
       WHERE r.id IS NULL`
    ),
  ]);

  const dishCounts = dishesPerRestaurantRes.rows.map((row) => ({
    restaurantId: row.restaurant_id,
    count: Number(row.count),
  }));

  const numericCounts = dishCounts.map((item) => item.count);

  return {
    totalRestaurants: Number(totalRestaurantsRes.rows[0]?.count ?? 0),
    totalDishes: Number(totalDishesRes.rows[0]?.count ?? 0),
    restaurantsByCity: byCityRes.rows.map((row) => ({
      city: row.city,
      count: Number(row.count),
    })),
    closedRestaurants: {
      count: closedRes.rows.length,
      ids: closedRes.rows.map((row) => row.id),
    },
    suspiciousRestaurants: {
      count: suspiciousRes.rows.length,
      ids: suspiciousRes.rows.map((row) => row.id),
    },
    dishesPerRestaurant: {
      min: numericCounts.length > 0 ? Math.min(...numericCounts) : 0,
      max: numericCounts.length > 0 ? Math.max(...numericCounts) : 0,
      restaurantsWithUnexpectedCount: dishCounts.filter((item) => item.count !== 25),
    },
    spiceLevelZeroDishCount: Number(spiceZeroRes.rows[0]?.count ?? 0),
    duplicateRestaurantIds: dupRestaurantsRes.rows.map((row) => ({
      id: row.id,
      count: Number(row.count),
    })),
    duplicateDishIds: dupDishesRes.rows.map((row) => ({
      id: row.id,
      count: Number(row.count),
    })),
    orphanDishReferencesCount: Number(orphanDishesRes.rows[0]?.count ?? 0),
  };
}

const entryArg = process.argv[1];
if (entryArg && import.meta.url.endsWith(path.basename(entryArg))) {
  void (async () => {
    try {
      const result = await verifyImportedDatasetSql();
      console.log(JSON.stringify(result, null, 2));
    } finally {
      await closeDatabasePool();
    }
  })();
}
