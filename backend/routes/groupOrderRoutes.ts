import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {
  AddGroupCartItemPayload,
  CreateGroupOrderPayload,
  JoinGroupOrderPayload,
  PlaceGroupOrderPayload,
  UpdateGroupCartItemPayload,
} from '../../shared/types/groupOrder.ts';
import { extractBearerToken } from '../auth/security.ts';
import { AuthUnauthorizedError, type AuthStore } from '../auth/store.ts';
import {
  CommerceError,
  CommerceForbiddenError,
  CommerceValidationError,
} from '../commerce/errors.ts';
import type { GroupOrderStore } from '../commerce/groupStore.ts';

function handleGroupError(error: unknown, reply: FastifyReply) {
  if (error instanceof AuthUnauthorizedError) {
    return reply.code(error.statusCode).send({ error: error.message });
  }
  if (error instanceof CommerceError) {
    return reply.code(error.statusCode).send({
      error: error.message,
      code: error.code,
      ...(error.details ? { details: error.details } : {}),
    });
  }
  throw error;
}

function rejectSpoofedUserId(body: unknown, authenticatedUserId: string): void {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  const record = body as Record<string, unknown>;
  const candidate = record.userId ?? record.user_id ?? record.addedByUserId ?? record.ownerUserId;
  if (candidate !== undefined && candidate !== authenticatedUserId) {
    throw new CommerceForbiddenError(
      'Cannot act on behalf of another user identity.',
      'USER_IDENTITY_MISMATCH'
    );
  }
}

export function registerGroupOrderRoutes(
  app: FastifyInstance,
  authStore: AuthStore,
  groupOrderStore: GroupOrderStore
): void {
  async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
    try {
      const token = extractBearerToken(request.headers.authorization);
      if (!token) {
        return reply.code(401).send({ error: 'Authentication required.' });
      }
      const session = await authStore.authenticateToken(token);
      (request as FastifyRequest & { authenticatedUserId?: string }).authenticatedUserId =
        session.userId;
    } catch (error) {
      return handleGroupError(error, reply);
    }
  }

  function getAuthUserId(request: FastifyRequest): string {
    return (request as FastifyRequest & { authenticatedUserId?: string }).authenticatedUserId ?? '';
  }

  app.get('/api/groups', { preHandler: requireAuth }, async (request, reply) => {
    try {
      const groups = await groupOrderStore.listUserGroups(getAuthUserId(request));
      return reply.send({ groups });
    } catch (error) {
      return handleGroupError(error, reply);
    }
  });

  app.post('/api/groups', { preHandler: requireAuth }, async (request, reply) => {
    try {
      const userId = getAuthUserId(request);
      rejectSpoofedUserId(request.body, userId);
      const group = await groupOrderStore.createGroup(
        userId,
        (request.body ?? {}) as CreateGroupOrderPayload
      );
      return reply.code(201).send({ group });
    } catch (error) {
      return handleGroupError(error, reply);
    }
  });

  app.post('/api/groups/join', { preHandler: requireAuth }, async (request, reply) => {
    try {
      const userId = getAuthUserId(request);
      rejectSpoofedUserId(request.body, userId);
      const body = (request.body ?? {}) as JoinGroupOrderPayload;
      const code = body.joinCode ?? body.join_code ?? '';
      const group = await groupOrderStore.joinGroup(userId, code);
      return reply.send({ group });
    } catch (error) {
      return handleGroupError(error, reply);
    }
  });

  app.get<{ Params: { groupId: string } }>(
    '/api/groups/:groupId',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const group = await groupOrderStore.getGroup(getAuthUserId(request), request.params.groupId);
        return reply.send({ group });
      } catch (error) {
        return handleGroupError(error, reply);
      }
    }
  );

  app.post<{ Params: { groupId: string } }>(
    '/api/groups/:groupId/items',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const userId = getAuthUserId(request);
        rejectSpoofedUserId(request.body, userId);
        const body = (request.body ?? {}) as AddGroupCartItemPayload;
        const group = await groupOrderStore.addGroupItem(userId, request.params.groupId, body);
        return reply.code(201).send({ group });
      } catch (error) {
        return handleGroupError(error, reply);
      }
    }
  );

  app.put<{ Params: { groupId: string; itemId: string } }>(
    '/api/groups/:groupId/items/:itemId',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const userId = getAuthUserId(request);
        rejectSpoofedUserId(request.body, userId);
        const body = (request.body ?? {}) as UpdateGroupCartItemPayload;
        if (typeof body.quantity !== 'number') {
          throw new CommerceValidationError('quantity must be a number.', 'INVALID_QUANTITY');
        }
        const group = await groupOrderStore.updateGroupItem(
          userId,
          request.params.groupId,
          request.params.itemId,
          body.quantity
        );
        return reply.send({ group });
      } catch (error) {
        return handleGroupError(error, reply);
      }
    }
  );

  app.delete<{ Params: { groupId: string; itemId: string } }>(
    '/api/groups/:groupId/items/:itemId',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const group = await groupOrderStore.removeGroupItem(
          getAuthUserId(request),
          request.params.groupId,
          request.params.itemId
        );
        return reply.send({ group });
      } catch (error) {
        return handleGroupError(error, reply);
      }
    }
  );

  app.post<{ Params: { groupId: string } }>(
    '/api/groups/:groupId/preview',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const userId = getAuthUserId(request);
        rejectSpoofedUserId(request.body, userId);
        const preview = await groupOrderStore.previewGroupOrder(userId, request.params.groupId);
        return reply.send(preview);
      } catch (error) {
        return handleGroupError(error, reply);
      }
    }
  );

  app.post<{ Params: { groupId: string } }>(
    '/api/groups/:groupId/checkout',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const userId = getAuthUserId(request);
        rejectSpoofedUserId(request.body, userId);
        const result = await groupOrderStore.placeGroupOrder(
          userId,
          request.params.groupId,
          (request.body ?? {}) as PlaceGroupOrderPayload
        );
        return reply.code(201).send(result);
      } catch (error) {
        return handleGroupError(error, reply);
      }
    }
  );

  app.get<{ Params: { groupId: string } }>(
    '/api/groups/:groupId/order',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const tracking = await groupOrderStore.getGroupOrderTracking(
          getAuthUserId(request),
          request.params.groupId
        );
        return reply.send({ tracking });
      } catch (error) {
        return handleGroupError(error, reply);
      }
    }
  );

  app.post<{ Params: { groupId: string } }>(
    '/api/groups/:groupId/close',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const userId = getAuthUserId(request);
        rejectSpoofedUserId(request.body, userId);
        const group = await groupOrderStore.closeGroup(userId, request.params.groupId);
        return reply.send({ group });
      } catch (error) {
        return handleGroupError(error, reply);
      }
    }
  );
}
