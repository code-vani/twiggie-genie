import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

export type TwiggyDatabase = NodePgDatabase<typeof schema>;

export interface DatabaseHealthResult {
  configured: boolean;
  connected: boolean;
  selectOneOk: boolean;
  message: string;
}

let envLoaded = false;
let poolInstance: Pool | null = null;
let dbInstance: TwiggyDatabase | null = null;

/**
 * Loads environment variables from .env.local (if present) and .env (if present)
 * without overwriting variables already injected by the runtime environment.
 */
export function loadDatabaseEnv(rootDir: string = process.cwd()): void {
  if (envLoaded) {
    return;
  }

  for (const filename of ['.env.local', '.env']) {
    const filePath = path.resolve(rootDir, filename);
    if (fs.existsSync(filePath)) {
      dotenv.config({ path: filePath, override: false });
    }
  }

  envLoaded = true;
}

export function getDatabaseUrl(): string | undefined {
  loadDatabaseEnv();
  const value = process.env.DATABASE_URL?.trim();
  return value && value.length > 0 ? value : undefined;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(getDatabaseUrl());
}

/**
 * Redacts any credentials from an error message or URL before logging or returning diagnostics.
 */
export function sanitizeDatabaseErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[REDACTED]');
}

export function getPool(): Pool {
  const connectionString = getDatabaseUrl();
  if (!connectionString) {
    throw new Error('DATABASE_URL environment variable is not set.');
  }

  if (!poolInstance) {
    poolInstance = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }

  return poolInstance;
}

export function getDb(): TwiggyDatabase {
  if (!dbInstance) {
    dbInstance = drizzle(getPool(), { schema });
  }
  return dbInstance;
}

export async function checkDatabaseConnection(): Promise<DatabaseHealthResult> {
  if (!isDatabaseConfigured()) {
    return {
      configured: false,
      connected: false,
      selectOneOk: false,
      message: 'DATABASE_URL is not configured in environment or .env/.env.local.',
    };
  }

  try {
    const db = getDb();
    const result = await db.execute<{ ok: number }>(sql`SELECT 1 AS ok`);
    const firstRow = result.rows[0];
    const selectOneOk = Number(firstRow?.ok) === 1;

    return {
      configured: true,
      connected: selectOneOk,
      selectOneOk,
      message: selectOneOk
        ? 'PostgreSQL connection verified via SELECT 1.'
        : 'PostgreSQL responded, but SELECT 1 verification returned an unexpected result.',
    };
  } catch (error) {
    return {
      configured: true,
      connected: false,
      selectOneOk: false,
      message: `PostgreSQL connection failed: ${sanitizeDatabaseErrorMessage(error)}`,
    };
  }
}

export async function closeDatabasePool(): Promise<void> {
  if (poolInstance) {
    const pool = poolInstance;
    poolInstance = null;
    dbInstance = null;
    await pool.end();
  }
}
