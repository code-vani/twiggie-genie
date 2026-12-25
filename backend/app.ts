import Fastify, { type FastifyInstance } from 'fastify';
import {
  checkDatabaseConnection,
  closeDatabasePool,
  isDatabaseConfigured,
} from '../database/index.ts';

/**
 * Fastify application factory wired to Neon PostgreSQL via Drizzle ORM.
 * Commerce endpoints (search, cart, orders, auth, AI chat, MCP tools) remain
 * deferred until Phase 1B+ after verification and approval.
 */
export function buildApp(): FastifyInstance {
  const app = Fastify({
    logger: true,
  });

  app.get('/health', async () => {
    return {
      status: 'ok',
      service: 'twiggy-genie-backend',
      phase: '1A-neon-setup',
      databaseConfigured: isDatabaseConfigured(),
    };
  });

  app.get('/health/db', async (_request, reply) => {
    const dbStatus = await checkDatabaseConnection();
    if (!dbStatus.connected) {
      return reply.code(503).send(dbStatus);
    }
    return dbStatus;
  });

  app.addHook('onClose', async () => {
    await closeDatabasePool();
  });

  return app;
}
