import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { ConversationalConstraints } from '../../shared/types/policy.ts';
import { extractBearerToken } from '../auth/security.ts';
import {
  AuthUnauthorizedError,
  type AuthenticatedSessionContext,
  type AuthStore,
} from '../auth/store.ts';
import type { CommerceStore } from '../commerce/store.ts';
import { resolveMcpPath } from './constants.ts';
import { createTwiggyMcpServer } from './server.ts';

export type McpConstraintsResolver = (
  session: AuthenticatedSessionContext
) => Promise<ConversationalConstraints | null | undefined> | ConversationalConstraints | null | undefined;

export interface RegisterMcpRoutesOptions {
  /** Optional override path (defaults to MCP_SERVER_PATH or "/mcp"). */
  path?: string;
  /**
   * Optional trusted server-side resolver for tightening-only application constraints
   * (`maxTotal`, `maxEtaMinutes`, `excludeAllergens`). Never read from untrusted MCP
   * tool arguments or client-supplied constraint headers.
   */
  applicationConstraintsResolver?: McpConstraintsResolver;
}

function sendJsonRpcError(
  reply: FastifyReply,
  statusCode: number,
  code: number,
  message: string
) {
  return reply.code(statusCode).send({
    jsonrpc: '2.0',
    error: {
      code,
      message,
    },
    id: null,
  });
}

/**
 * Registers the remote Streamable HTTP MCP server endpoint (default: `/mcp`) on Fastify.
 * Every HTTP request must carry a valid Bearer session token verified by AuthStore.
 */
export function registerMcpRoutes(
  app: FastifyInstance,
  authStore: AuthStore,
  commerceStore: CommerceStore,
  options: RegisterMcpRoutesOptions = {}
): void {
  const mcpPath = options.path ?? resolveMcpPath();

  const requireMcpAuth = async (request: FastifyRequest, reply: FastifyReply) => {
    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      reply.header('WWW-Authenticate', 'Bearer');
      return sendJsonRpcError(
        reply,
        401,
        -32001,
        'Authentication required. Provide a valid Authorization: Bearer <token> header.'
      );
    }

    try {
      request.authSession = await authStore.authenticateToken(token);
    } catch (error) {
      if (error instanceof AuthUnauthorizedError) {
        reply.header('WWW-Authenticate', 'Bearer');
        return sendJsonRpcError(reply, 401, -32001, error.message);
      }
      throw error;
    }
  };

  app.post(
    mcpPath,
    { preHandler: requireMcpAuth },
    async (request, reply) => {
      const session = request.authSession!;
      const applicationConstraints = options.applicationConstraintsResolver
        ? await options.applicationConstraintsResolver(session)
        : undefined;

      const mcpServer = createTwiggyMcpServer({
        userId: session.userId,
        commerceStore,
        applicationConstraints: applicationConstraints ?? null,
      });

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      let cleanedUp = false;
      const cleanup = async () => {
        if (cleanedUp) return;
        cleanedUp = true;
        await Promise.allSettled([transport.close(), mcpServer.close()]);
      };

      reply.raw.once('close', () => {
        void cleanup();
      });

      try {
        await mcpServer.connect(transport);
        reply.hijack();
        await transport.handleRequest(request.raw, reply.raw, request.body);
      } catch (error) {
        await cleanup();
        if (!reply.raw.headersSent) {
          reply.raw.writeHead(500, { 'content-type': 'application/json' });
          reply.raw.end(
            JSON.stringify({
              jsonrpc: '2.0',
              error: {
                code: -32603,
                message:
                  error instanceof Error
                    ? error.message
                    : 'Internal MCP transport error.',
              },
              id: null,
            })
          );
        }
      }
    }
  );

  app.get(
    mcpPath,
    { preHandler: requireMcpAuth },
    async (_request, reply) => {
      reply.header('Allow', 'POST');
      return sendJsonRpcError(
        reply,
        405,
        -32000,
        'Method Not Allowed. This stateless Streamable HTTP MCP server accepts POST requests.'
      );
    }
  );

  app.delete(
    mcpPath,
    { preHandler: requireMcpAuth },
    async (_request, reply) => {
      reply.header('Allow', 'POST');
      return sendJsonRpcError(
        reply,
        405,
        -32000,
        'Method Not Allowed. This stateless Streamable HTTP MCP server does not manage sessions.'
      );
    }
  );
}
