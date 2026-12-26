import Fastify, { LogController, type FastifyInstance } from 'fastify';
import {
  checkDatabaseConnection,
  closeDatabasePool,
  getDb,
  isDatabaseConfigured,
} from '../database/index.ts';
import type { AgentModelProvider } from './agent/index.ts';
import { createDrizzleAuthStore, type AuthStore } from './auth/store.ts';
import { createDrizzleChatStore, type ChatStore } from './chat/store.ts';
import { createDrizzleCommerceStore, type CommerceStore } from './commerce/store.ts';
import {
  createDrizzleGroupOrderStore,
  type GroupOrderStore,
} from './commerce/groupStore.ts';
import {
  registerMcpRoutes,
  type McpConstraintsResolver,
} from './mcp/index.ts';
import { registerAuthRoutes } from './routes/authRoutes.ts';
import { registerChatRoutes } from './routes/chatRoutes.ts';
import { registerCommerceRoutes } from './routes/commerceRoutes.ts';
import { registerGroupOrderRoutes } from './routes/groupOrderRoutes.ts';

export interface BuildAppOptions {
  authStore?: AuthStore;
  commerceStore?: CommerceStore;
  groupOrderStore?: GroupOrderStore;
  chatStore?: ChatStore;
  agentProvider?: AgentModelProvider;
  basicModeProvider?: AgentModelProvider;
  mcpConstraintsResolver?: McpConstraintsResolver;
  mcpPath?: string;
}

/**
 * Fastify application factory wired to Neon PostgreSQL via Drizzle ORM.
 * Redacts Authorization and Cookie headers from logs to prevent token exposure.
 */
export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: {
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
    logController: new LogController({
      disableRequestLogging: (req) => {
        const requestPath = (req.url ?? '/').split('?')[0];
        return !(
          requestPath === '/health' ||
          requestPath.startsWith('/health/') ||
          requestPath === '/api' ||
          requestPath.startsWith('/api/') ||
          requestPath === '/mcp' ||
          requestPath.startsWith('/mcp/')
        );
      },
    }),
  });

  app.get('/health', async () => {
    return {
      status: 'ok',
      service: 'twiggy-genie-backend',
      phase: '4b-1-agent-and-chat-stream',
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

  const authStore = options.authStore ?? createDrizzleAuthStore(getDb);
  const commerceStore = options.commerceStore ?? createDrizzleCommerceStore(getDb);
  const groupOrderStore = options.groupOrderStore ?? createDrizzleGroupOrderStore(getDb);
  const chatStore = options.chatStore ?? createDrizzleChatStore(getDb);
  registerAuthRoutes(app, authStore);
  registerCommerceRoutes(app, authStore, commerceStore);
  registerGroupOrderRoutes(app, authStore, groupOrderStore);
  registerChatRoutes(app, authStore, commerceStore, chatStore, {
    agentProvider: options.agentProvider,
    basicModeProvider: options.basicModeProvider,
    groupOrderStore,
  });
  registerMcpRoutes(app, authStore, commerceStore, {
    path: options.mcpPath,
    applicationConstraintsResolver: options.mcpConstraintsResolver,
  });

  app.addHook('onClose', async () => {
    await closeDatabasePool();
  });

  return app;
}
