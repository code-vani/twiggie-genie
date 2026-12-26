import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { extractBearerToken } from '../auth/security.ts';
import {
  AuthConflictError,
  AuthForbiddenError,
  AuthNotFoundError,
  AuthUnauthorizedError,
  type AuthenticatedSessionContext,
  type AuthStore,
} from '../auth/store.ts';
import { AuthValidationError } from '../auth/validators.ts';

declare module 'fastify' {
  interface FastifyRequest {
    authSession?: AuthenticatedSessionContext;
  }
}

function handleAuthRouteError(error: unknown, reply: FastifyReply) {
  if (
    error instanceof AuthValidationError ||
    error instanceof AuthConflictError ||
    error instanceof AuthUnauthorizedError ||
    error instanceof AuthForbiddenError ||
    error instanceof AuthNotFoundError
  ) {
    return reply.code(error.statusCode).send({ error: error.message });
  }
  throw error;
}

export function registerAuthRoutes(app: FastifyInstance, store: AuthStore): void {
  const requireAuth = async (request: FastifyRequest, reply: FastifyReply) => {
    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      return reply.code(401).send({ error: 'Missing or malformed Authorization Bearer token.' });
    }
    try {
      request.authSession = await store.authenticateToken(token);
    } catch (error) {
      return handleAuthRouteError(error, reply);
    }
  };

  app.post('/api/auth/signup', async (request, reply) => {
    try {
      const result = await store.signup(request.body);
      return reply.code(201).send(result);
    } catch (error) {
      return handleAuthRouteError(error, reply);
    }
  });

  app.post('/api/auth/login', async (request, reply) => {
    try {
      const result = await store.login(request.body);
      return reply.code(200).send(result);
    } catch (error) {
      return handleAuthRouteError(error, reply);
    }
  });

  app.post(
    '/api/auth/logout',
    { preHandler: requireAuth },
    async (request, reply) => {
      const session = request.authSession!;
      await store.logoutSession(session.sessionId);
      return reply.code(200).send({ success: true });
    }
  );

  app.get(
    '/api/auth/me',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const user = await store.getProfile(request.authSession!.userId);
        return reply.code(200).send({ user });
      } catch (error) {
        return handleAuthRouteError(error, reply);
      }
    }
  );

  app.get(
    '/api/profile',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const profile = await store.getProfile(request.authSession!.userId);
        return reply.code(200).send({ profile });
      } catch (error) {
        return handleAuthRouteError(error, reply);
      }
    }
  );

  const handleUpdateSelfProfile = async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = request.body as Record<string, unknown> | undefined;
      if (
        body &&
        typeof body === 'object' &&
        body.userId !== undefined &&
        body.userId !== request.authSession!.userId
      ) {
        throw new AuthForbiddenError('Cannot access or modify another user profile.');
      }
      const profile = await store.updateProfile(request.authSession!.userId, request.body);
      return reply.code(200).send({ profile });
    } catch (error) {
      return handleAuthRouteError(error, reply);
    }
  };

  app.put('/api/profile', { preHandler: requireAuth }, handleUpdateSelfProfile);
  app.patch('/api/profile', { preHandler: requireAuth }, handleUpdateSelfProfile);

  app.get<{ Params: { userId: string } }>(
    '/api/profile/:userId',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        if (request.params.userId !== request.authSession!.userId) {
          throw new AuthForbiddenError('Cannot access another user profile.');
        }
        const profile = await store.getProfile(request.authSession!.userId);
        return reply.code(200).send({ profile });
      } catch (error) {
        return handleAuthRouteError(error, reply);
      }
    }
  );

  const handleUpdateProfileById = async (
    request: FastifyRequest<{ Params: { userId: string } }>,
    reply: FastifyReply
  ) => {
    try {
      if (request.params.userId !== request.authSession!.userId) {
        throw new AuthForbiddenError('Cannot modify another user profile.');
      }
      const body = request.body as Record<string, unknown> | undefined;
      if (
        body &&
        typeof body === 'object' &&
        body.userId !== undefined &&
        body.userId !== request.authSession!.userId
      ) {
        throw new AuthForbiddenError('Cannot modify another user profile.');
      }
      const profile = await store.updateProfile(request.authSession!.userId, request.body);
      return reply.code(200).send({ profile });
    } catch (error) {
      return handleAuthRouteError(error, reply);
    }
  };

  app.put<{ Params: { userId: string } }>(
    '/api/profile/:userId',
    { preHandler: requireAuth },
    handleUpdateProfileById
  );
  app.patch<{ Params: { userId: string } }>(
    '/api/profile/:userId',
    { preHandler: requireAuth },
    handleUpdateProfileById
  );

  app.post('/api/eval/token', async (request, reply) => {
    try {
      const response = await store.createEvalToken(request.body);
      return reply.code(200).send(response);
    } catch (error) {
      return handleAuthRouteError(error, reply);
    }
  });
}
