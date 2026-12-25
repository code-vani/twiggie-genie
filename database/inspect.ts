import { sql } from 'drizzle-orm';
import { getPool } from './connection.ts';

export interface DatabaseTableInfo {
  schema: string;
  name: string;
}

export interface DrizzleMigrationRow {
  id: number;
  hash: string;
  created_at: string | number;
}

export interface DatabaseInspectionResult {
  tables: DatabaseTableInfo[];
  hasDrizzleMigrationsTable: boolean;
  drizzleMigrationsSchema: string | null;
  appliedMigrations: DrizzleMigrationRow[];
  existingCounts: {
    restaurants: number | null;
    dishes: number | null;
  };
}

/**
 * Inspects existing tables and Drizzle migration history in Neon PostgreSQL
 * without assuming the database is empty.
 */
export async function inspectNeonDatabase(): Promise<DatabaseInspectionResult> {
  const pool = getPool();

  const tablesRes = await pool.query<{ table_schema: string; table_name: string }>(
    `SELECT table_schema, table_name
     FROM information_schema.tables
     WHERE table_type = 'BASE TABLE'
       AND table_schema NOT IN ('pg_catalog', 'information_schema')
     ORDER BY table_schema, table_name`
  );

  const tables: DatabaseTableInfo[] = tablesRes.rows.map((row) => ({
    schema: row.table_schema,
    name: row.table_name,
  }));

  const migTable = tables.find((t) => t.name === '__drizzle_migrations');
  let appliedMigrations: DrizzleMigrationRow[] = [];

  if (migTable) {
    const schemaIdent = migTable.schema === 'drizzle' ? 'drizzle' : 'public';
    const migRes = await pool.query<DrizzleMigrationRow>(
      `SELECT id, hash, created_at FROM "${schemaIdent}"."__drizzle_migrations" ORDER BY id ASC`
    );
    appliedMigrations = migRes.rows;
  }

  let restaurantsCount: number | null = null;
  let dishesCount: number | null = null;

  if (tables.some((t) => t.schema === 'public' && t.name === 'restaurants')) {
    const countRes = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM "public"."restaurants"'
    );
    restaurantsCount = Number(countRes.rows[0]?.count ?? 0);
  }

  if (tables.some((t) => t.schema === 'public' && t.name === 'dishes')) {
    const countRes = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM "public"."dishes"'
    );
    dishesCount = Number(countRes.rows[0]?.count ?? 0);
  }

  return {
    tables,
    hasDrizzleMigrationsTable: Boolean(migTable),
    drizzleMigrationsSchema: migTable?.schema ?? null,
    appliedMigrations,
    existingCounts: {
      restaurants: restaurantsCount,
      dishes: dishesCount,
    },
  };
}

export { sql };
