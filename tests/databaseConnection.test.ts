import { describe, expect, it } from 'vitest';
import { buildApp } from '../backend/app.ts';
import { sanitizeDatabaseErrorMessage } from '../database/connection.ts';

describe('Neon PostgreSQL Connection & Fastify Health Wiring', () => {
  it('masks PostgreSQL connection strings from error messages', () => {
    const raw = new Error(
      'connect failed for postgresql://neondb_owner:secret_pw_123@ep-test.aws.neon.tech/neondb?sslmode=require'
    );
    const sanitized = sanitizeDatabaseErrorMessage(raw);

    expect(sanitized).not.toContain('secret_pw_123');
    expect(sanitized).not.toContain('neondb_owner');
    expect(sanitized).toContain('postgresql://[REDACTED]');
  });

  it('exposes /health cleanly via Fastify inject', async () => {
    const app = buildApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/health',
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.status).toBe('ok');
      expect(body.service).toBe('twiggy-genie-backend');
      expect(typeof body.databaseConfigured).toBe('boolean');
    } finally {
      await app.close();
    }
  });

  it('returns 503 on /health/db when DATABASE_URL is not configured', async () => {
    const previousUrl = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    const app = buildApp();

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/health/db',
      });

      expect(response.statusCode).toBe(503);
      const body = response.json();
      expect(body.configured).toBe(false);
      expect(body.connected).toBe(false);
      expect(body.selectOneOk).toBe(false);
    } finally {
      await app.close();
      if (previousUrl !== undefined) {
        process.env.DATABASE_URL = previousUrl;
      }
    }
  });
});
