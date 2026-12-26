import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AgentSseEvent, ChatStreamRequestPayload } from '../../shared/types/agent.ts';
import type {
  CreateConversationInput,
  CreateMemoryInput,
  UpdateConversationInput,
  UpdateMemoryInput,
} from '../../shared/types/chat.ts';
import { extractBearerToken } from '../auth/security.ts';
import { AuthUnauthorizedError, type AuthStore } from '../auth/store.ts';
import {
  AgentAbortedError,
  AgentError,
  buildContextualRecommendationContext,
  runAgentTurn,
  type AgentModelProvider,
} from '../agent/index.ts';
import {
  assertNoSecretText,
  ChatForbiddenError,
  ChatStoreError,
  ChatValidationError,
  normalizeActiveRestaurantId,
  normalizeConversationMode,
  type ChatStore,
} from '../chat/store.ts';
import { CommerceError, type CommerceStore, type GroupOrderStore } from '../commerce/index.ts';

export interface RegisterChatRoutesOptions {
  agentProvider?: AgentModelProvider;
  basicModeProvider?: AgentModelProvider;
  groupOrderStore?: GroupOrderStore;
  maxToolRounds?: number;
  timeoutMs?: number;
  weatherFetchFn?: typeof fetch;
  now?: Date;
}

function handleChatError(error: unknown, reply: FastifyReply) {
  if (error instanceof AuthUnauthorizedError) {
    return reply.code(error.statusCode).send({ error: error.message, code: 'UNAUTHORIZED' });
  }
  if (error instanceof ChatStoreError) {
    return reply.code(error.statusCode).send({ error: error.message, code: error.code });
  }
  if (error instanceof CommerceError) {
    return reply.code(error.statusCode).send({
      error: error.message,
      code: error.code,
      ...(error.details ? { details: error.details } : {}),
    });
  }
  if (error instanceof AgentError) {
    return reply.code(error.statusCode).send({ error: error.message, code: error.code });
  }
  throw error;
}

function rejectSpoofedBodyUserId(body: unknown, authenticatedUserId: string): void {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return;
  }
  const record = body as Record<string, unknown>;
  const candidate = record.userId ?? record.user_id;
  if (
    candidate !== undefined &&
    (typeof candidate !== 'string' ||
      candidate.trim().toLowerCase() !== authenticatedUserId.trim().toLowerCase())
  ) {
    throw new ChatForbiddenError(
      'Cannot act on behalf of another user identity.',
      'USER_IDENTITY_MISMATCH'
    );
  }
}

function requireObjectBody<T>(body: unknown): T {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ChatValidationError('Request body must be a JSON object.');
  }
  return body as T;
}

function formatSseFrame(event: AgentSseEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

export function registerChatRoutes(
  app: FastifyInstance,
  authStore: AuthStore,
  commerceStore: CommerceStore,
  chatStore: ChatStore,
  options: RegisterChatRoutesOptions = {}
): void {
  const requireAuth = async (request: FastifyRequest, reply: FastifyReply) => {
    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      return reply.code(401).send({ error: 'Missing or malformed Authorization Bearer token.' });
    }
    try {
      request.authSession = await authStore.authenticateToken(token);
    } catch (error) {
      return handleChatError(error, reply);
    }
  };

  // ---------------------------------------------------------------------------
  // Time & Weather Contextual Recommendations Snapshot (never invents weather)
  // ---------------------------------------------------------------------------
  app.get('/api/context', { preHandler: requireAuth }, async (request, reply) => {
    try {
      const profile = await authStore.getProfile(request.authSession!.userId);
      const context = await buildContextualRecommendationContext({
        city: profile.city,
        lat: profile.lat,
        lng: profile.lng,
        now: options.now,
        fetchFn: options.weatherFetchFn,
      });
      return reply.code(200).send({ context });
    } catch (error) {
      return handleChatError(error, reply);
    }
  });

  // ---------------------------------------------------------------------------
  // Conversations CRUD
  // ---------------------------------------------------------------------------
  app.get('/api/conversations', { preHandler: requireAuth }, async (request, reply) => {
    try {
      const conversations = await chatStore.listConversations(request.authSession!.userId);
      return reply.code(200).send({ conversations });
    } catch (error) {
      return handleChatError(error, reply);
    }
  });

  app.post('/api/conversations', { preHandler: requireAuth }, async (request, reply) => {
    try {
      rejectSpoofedBodyUserId(request.body, request.authSession!.userId);
      const body =
        request.body === undefined || request.body === null
          ? ({} as CreateConversationInput)
          : requireObjectBody<CreateConversationInput>(request.body);
      const conversation = await chatStore.createConversation(request.authSession!.userId, {
        title: body.title,
        activeRestaurantId: body.activeRestaurantId,
        mode: body.mode,
      });
      return reply.code(201).send({ conversation });
    } catch (error) {
      return handleChatError(error, reply);
    }
  });

  app.get<{ Params: { id: string } }>(
    '/api/conversations/:id',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const conversation = await chatStore.getConversation(
          request.authSession!.userId,
          request.params.id
        );
        return reply.code(200).send({ conversation });
      } catch (error) {
        return handleChatError(error, reply);
      }
    }
  );

  app.patch<{ Params: { id: string } }>(
    '/api/conversations/:id',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        rejectSpoofedBodyUserId(request.body, request.authSession!.userId);
        const body = requireObjectBody<UpdateConversationInput>(request.body);
        const conversation = await chatStore.updateConversation(
          request.authSession!.userId,
          request.params.id,
          {
            title: body.title,
            activeRestaurantId: body.activeRestaurantId,
            lastPreviewConfirmationId: body.lastPreviewConfirmationId,
            mode: body.mode,
          }
        );
        return reply.code(200).send({ conversation });
      } catch (error) {
        return handleChatError(error, reply);
      }
    }
  );

  app.delete<{ Params: { id: string } }>(
    '/api/conversations/:id',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        await chatStore.deleteConversation(request.authSession!.userId, request.params.id);
        return reply.code(204).send();
      } catch (error) {
        return handleChatError(error, reply);
      }
    }
  );

  app.get<{ Params: { id: string } }>(
    '/api/conversations/:id/messages',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const messages = await chatStore.listMessages(
          request.authSession!.userId,
          request.params.id
        );
        return reply.code(200).send({ messages });
      } catch (error) {
        return handleChatError(error, reply);
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Soft Preference Memories CRUD (isolated from user_profiles diet/allergens)
  // ---------------------------------------------------------------------------
  app.get('/api/memories', { preHandler: requireAuth }, async (request, reply) => {
    try {
      const memories = await chatStore.listMemories(request.authSession!.userId);
      return reply.code(200).send({ memories });
    } catch (error) {
      return handleChatError(error, reply);
    }
  });

  app.post('/api/memories', { preHandler: requireAuth }, async (request, reply) => {
    try {
      rejectSpoofedBodyUserId(request.body, request.authSession!.userId);
      const body = requireObjectBody<CreateMemoryInput>(request.body);
      const memory = await chatStore.createMemory(request.authSession!.userId, {
        category: body.category,
        key: body.key,
        value: body.value,
        source: body.source ?? 'explicit_user',
        confidence: body.confidence ?? 0.9,
      });
      return reply.code(201).send({ memory });
    } catch (error) {
      return handleChatError(error, reply);
    }
  });

  app.patch<{ Params: { id: string } }>(
    '/api/memories/:id',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        rejectSpoofedBodyUserId(request.body, request.authSession!.userId);
        const body = requireObjectBody<UpdateMemoryInput>(request.body);
        const memory = await chatStore.updateMemory(
          request.authSession!.userId,
          request.params.id,
          {
            value: body.value,
            source: body.source,
            confidence: body.confidence,
          }
        );
        return reply.code(200).send({ memory });
      } catch (error) {
        return handleChatError(error, reply);
      }
    }
  );

  app.delete<{ Params: { id: string } }>(
    '/api/memories/:id',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        await chatStore.deleteMemory(request.authSession!.userId, request.params.id);
        return reply.code(204).send();
      } catch (error) {
        return handleChatError(error, reply);
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Authenticated SSE Chat Stream
  // ---------------------------------------------------------------------------
  app.post('/api/chat/stream', { preHandler: requireAuth }, async (request, reply) => {
    const userId = request.authSession!.userId;
    let body: ChatStreamRequestPayload;
    let validatedConversationId: string | undefined;
    let validatedMode: ReturnType<typeof normalizeConversationMode> | undefined;
    let validatedActiveRestaurantId: string | null | undefined;

    try {
      rejectSpoofedBodyUserId(request.body, userId);
      body = requireObjectBody<ChatStreamRequestPayload>(request.body);

      if (typeof body.message !== 'string' || body.message.trim().length === 0) {
        throw new ChatValidationError('Message cannot be empty.', 'INVALID_MESSAGE');
      }
      if (body.message.length > 4000) {
        throw new ChatValidationError('Message cannot exceed 4000 characters.', 'MESSAGE_TOO_LONG');
      }
      // Reject secret content with explicit HTTP 400 before opening SSE stream.
      assertNoSecretText(body.message, 'Message content');

      if (body.mode !== undefined) {
        validatedMode = normalizeConversationMode(body.mode);
      }
      if (body.activeRestaurantId !== undefined) {
        validatedActiveRestaurantId = normalizeActiveRestaurantId(body.activeRestaurantId);
      }
      if (body.conversationId !== undefined && body.conversationId !== null) {
        const owned = await chatStore.getConversation(userId, body.conversationId);
        validatedConversationId = owned.id;
      }
    } catch (error) {
      return handleChatError(error, reply);
    }

    // Switch to raw SSE response only after auth, validation, and ownership pass.
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const abortController = new AbortController();
    let streamFinished = false;
    let streamErrored = false;
    let waitingForDrain = false;

    const onResponseClose = () => {
      if (!streamFinished && !res.writableEnded) {
        abortController.abort(new Error('SSE client disconnected.'));
      }
    };
    const onResponseError = () => {
      streamErrored = true;
      if (!streamFinished) {
        abortController.abort(new Error('SSE response stream error.'));
      }
    };
    res.once('close', onResponseClose);
    res.once('error', onResponseError);

    const writeEvent = (event: AgentSseEvent) => {
      if (streamFinished || streamErrored || res.writableEnded || res.destroyed) return;
      try {
        const flushed = res.write(formatSseFrame(event));
        if (!flushed && !waitingForDrain && typeof res.once === 'function') {
          waitingForDrain = true;
          res.once('drain', () => {
            waitingForDrain = false;
          });
        }
      } catch {
        streamErrored = true;
        abortController.abort(new Error('Failed to write SSE event frame.'));
      }
    };

    try {
      if (res.writableEnded || res.destroyed) {
        abortController.abort(new Error('SSE response already closed.'));
      } else {
        await runAgentTurn({
          userId,
          message: body.message,
          conversationId: validatedConversationId,
          mode: validatedMode,
          activeRestaurantId: validatedActiveRestaurantId,
          authStore,
          commerceStore,
          groupOrderStore: options.groupOrderStore,
          chatStore,
          emitEvent: writeEvent,
          signal: abortController.signal,
          agentProvider: options.agentProvider,
          basicModeProvider: options.basicModeProvider,
          maxToolRounds: options.maxToolRounds,
          timeoutMs: options.timeoutMs,
          weatherFetchFn: options.weatherFetchFn,
          now: options.now,
        });
      }
    } catch (error) {
      if (
        !(error instanceof AgentAbortedError) &&
        !abortController.signal.aborted &&
        !streamErrored
      ) {
        const code =
          error instanceof ChatStoreError || error instanceof AgentError
            ? error.code
            : error instanceof CommerceError
              ? error.code
              : 'CHAT_STREAM_ERROR';
        const message =
          error instanceof ChatStoreError || error instanceof CommerceError
            ? error.message
            : 'An unexpected error occurred while processing your message.';
        writeEvent({
          type: 'error',
          data: {
            code,
            message,
            retryable: error instanceof AgentError ? error.retryable : false,
          },
        });
      }
    } finally {
      streamFinished = true;
      res.removeListener('close', onResponseClose);
      res.removeListener('error', onResponseError);
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    }
  });
}
