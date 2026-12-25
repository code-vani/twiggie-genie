import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { closeDatabasePool, getDb, loadDatabaseEnv } from './connection.ts';
import { inspectNeonDatabase, type DatabaseInspectionResult } from './inspect.ts';
import * as schema from './schema.ts';

export interface MigrationRunResult {
  migrationsFolder: string;
  before: DatabaseInspectionResult;
  after: DatabaseInspectionResult;
}

/**
 * Applies reproducible Drizzle SQL migrations without dropping tables or resetting data.
 * Prefers DATABASE_URL_UNPOOLED when set (per Neon best practice), falling back to DATABASE_URL.
 */
export async function applyMigrations(
  rootDir: string = process.cwd()
): Promise<MigrationRunResult> {
  loadDatabaseEnv(rootDir);
  const migrationsFolder = path.resolve(rootDir, 'database/migrations');
  const before = await inspectNeonDatabase();

  const unpooledUrl = process.env.DATABASE_URL_UNPOOLED?.trim();
  if (unpooledUrl) {
    const migrationPool = new Pool({
      connectionString: unpooledUrl,
      max: 1,
      connectionTimeoutMillis: 10_000,
    });
    try {
      const migrationDb = drizzle(migrationPool, { schema });
      await migrate(migrationDb, { migrationsFolder });
    } finally {
      await migrationPool.end();
    }
  } else {
    const db = getDb();
    await migrate(db, { migrationsFolder });
  }

  const after = await inspectNeonDatabase();

  return {
    migrationsFolder,
    before,
    after,
  };
}

const entryArg = process.argv[1];
if (entryArg && import.meta.url.endsWith(path.basename(entryArg))) {
  void (async () => {
    try {
      const result = await applyMigrations();
      console.log(JSON.stringify(result, null, 2));
    } finally {
      await closeDatabasePool();
    }
  })();
}
