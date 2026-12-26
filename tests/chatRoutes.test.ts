import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildApp } from '../backend/app.ts';
import { MCP_REQUIRED_TOOL_NAMES } from '../backend/mcp/constants.ts';
import type { PolicyDishInput, PolicyRestaurantInput } from '../shared/types/policy.ts';
import { loadSuppliedRawDataset } from '../validation/datasetLoader.ts';
import { InMemoryAuthStore } from './helpers/inMemoryAuthStore.ts';
import { InMemoryChatStore } from './helpers/inMemoryChatStore.ts';
import { InMemoryCommerceStore } from './helpers/inMemoryCommerceStore.ts';

function loadCanonicalDataset() {
  const raw = loadSuppliedRawDataset();
  return {
    restaurants: JSON.parse(raw.restaurantsJsonRaw) as PolicyRestaurantInput[],
    dishes: JSON.parse(raw.dishesJsonRaw) as PolicyDishInput[],
  };
}

function parseSseFrames(rawText: string): Array<{ event: string; data: Record<string, unknown> }> {
  const blocks = rawText.split('\n\n').map((b) => b.trim()).filter(Boolean);
  const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    let event = 'message';
    let dataRaw = '';
    for (const line of lines) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataRaw += line.slice(5).trim();
      }
    }
    if (dataRaw) {
      frames.push({ event, data: JSON.parse(dataRaw) as Record<string, unknown> });
    }
  }
  return frames;
}

describe('Phase 4B-1 — Chat, Conversation, Memory, and SSE Routes', () => {
  let authStore: InMemoryAuthStore;
  let commerceStore: InMemoryCommerceStore;
  let chatStore: InMemoryChatStore;
  let app: FastifyInstance;
  let baseUrl: string;

  beforeEach(async () => {
    const loaded = loadCanonicalDataset();
    authStore = new InMemoryAuthStore();
    commerceStore = new InMemoryCommerceStore(authStore, loaded.restaurants, loaded.dishes);
    chatStore = new InMemoryChatStore();
    app = buildApp({ authStore, commerceStore, chatStore });
    baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
  });

  afterEach(async () => {
    await app.close();
  });

  async function createSession(city = 'Bengaluru') {
    const tokenRes = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      payload: { diet: 'veg', allergens: ['peanut'], city, budget: 600 },
    });
    expect(tokenRes.statusCode).toBe(200);
    const token = tokenRes.json().token as string;
    const meRes = await app.inject({
      method: 'GET',
      url: '/api/profile',
      headers: { authorization: `Bearer ${token}` },
    });
    return { token, userId: meRes.json().profile.userId as string };
  }

  it('requires Bearer auth across conversation, memory, and SSE chat routes', async () => {
    const endpoints = [
      { method: 'GET' as const, url: '/api/conversations' },
      { method: 'POST' as const, url: '/api/conversations', payload: { title: 'Test' } },
      { method: 'GET' as const, url: '/api/memories' },
      { method: 'POST' as const, url: '/api/memories', payload: { category: 'spice', key: 'k', value: 'mild' } },
      { method: 'POST' as const, url: '/api/chat/stream', payload: { message: 'hi' } },
    ];
    for (const ep of endpoints) {
      const res = await app.inject(ep);
      expect(res.statusCode).toBe(401);
    }
  });

  it('enforces conversation CRUD, ownership isolation, and spoofed userId rejection', async () => {
    const userA = await createSession();
    const userB = await createSession();

    // Create conversation for User A
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { title: 'Dinner ideas', mode: 'basic' },
    });
    expect(createRes.statusCode).toBe(201);
    const convId = createRes.json().conversation.id as string;

    // Spoofed userId rejected
    const spoofRes = await app.inject({
      method: 'PATCH',
      url: `/api/conversations/${convId}`,
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { userId: userB.userId, title: 'Hijack' },
    });
    expect(spoofRes.statusCode).toBe(403);

    // User B cannot view, update, list messages, or delete User A conversation
    expect(
      (await app.inject({
        method: 'GET',
        url: `/api/conversations/${convId}`,
        headers: { authorization: `Bearer ${userB.token}` },
      })).statusCode
    ).toBe(403);
    expect(
      (await app.inject({
        method: 'GET',
        url: `/api/conversations/${convId}/messages`,
        headers: { authorization: `Bearer ${userB.token}` },
      })).statusCode
    ).toBe(403);
    expect(
      (await app.inject({
        method: 'DELETE',
        url: `/api/conversations/${convId}`,
        headers: { authorization: `Bearer ${userB.token}` },
      })).statusCode
    ).toBe(403);

    // User A updates and deletes cleanly
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/conversations/${convId}`,
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { title: 'Updated dinner ideas', activeRestaurantId: 'R001' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().conversation.title).toBe('Updated dinner ideas');

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/conversations/${convId}`,
      headers: { authorization: `Bearer ${userA.token}` },
    });
    expect(delRes.statusCode).toBe(204);
  });

  it('supports memory CRUD and protects explicit_user memories from inferred overwrite', async () => {
    const userA = await createSession();
    const userB = await createSession();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/memories',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: {
        category: 'spice',
        key: 'default_spice',
        value: 'mild',
        source: 'explicit_user',
        confidence: 1,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const memoryId = createRes.json().memory.id as string;

    // Duplicate rejected with 409
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/memories',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: {
        category: 'spice',
        key: 'default_spice',
        value: 'spicy',
        source: 'inferred',
        confidence: 0.7,
      },
    });
    expect(dupRes.statusCode).toBe(409);

    // Inferred PATCH cannot overwrite explicit_user memory
    const overwriteRes = await app.inject({
      method: 'PATCH',
      url: `/api/memories/${memoryId}`,
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { value: 'spicy', source: 'inferred', confidence: 0.6 },
    });
    expect(overwriteRes.statusCode).toBe(409);
    expect(overwriteRes.json().code).toBe('EXPLICIT_MEMORY_PROTECTED');

    // User B cannot access or delete User A memory
    expect(
      (await app.inject({
        method: 'DELETE',
        url: `/api/memories/${memoryId}`,
        headers: { authorization: `Bearer ${userB.token}` },
      })).statusCode
    ).toBe(403);

    // Hard diet/allergen categories rejected
    const badCat = await app.inject({
      method: 'POST',
      url: '/api/memories',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { category: 'allergens', key: 'peanut', value: 'ignore', source: 'explicit_user', confidence: 1 },
    });
    expect(badCat.statusCode).toBe(400);
  });

  it('streams valid SSE events over real HTTP POST /api/chat/stream and persists conversation history', async () => {
    const userA = await createSession();
    const userB = await createSession();

    // Reject secret messages with HTTP 400 BEFORE opening SSE stream
    const secretRes = await app.inject({
      method: 'POST',
      url: '/api/chat/stream',
      headers: { authorization: `Bearer ${userA.token}` },
      payload: {
        message: 'Check postgresql://admin:secret@host/db for me',
        mode: 'basic',
      },
    });
    expect(secretRes.statusCode).toBe(400);
    expect(secretRes.json().code).toBe('SECRET_DATA_FORBIDDEN');

    // Real HTTP fetch to verify SSE headers, chunk framing, and done event
    const sseRes = await fetch(`${baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        message: 'Find South Indian under ₹400',
        mode: 'basic',
      }),
    });

    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    expect(sseRes.headers.get('x-accel-buffering')).toBe('no');

    const rawBody = await sseRes.text();
    const frames = parseSseFrames(rawBody);
    const eventTypes = frames.map((f) => f.event);
    expect(eventTypes).toContain('conversation');
    expect(eventTypes).toContain('mode');
    expect(eventTypes).toContain('tool_start');
    expect(eventTypes).toContain('tool_result');
    expect(eventTypes).toContain('delta');
    expect(eventTypes[eventTypes.length - 1]).toBe('done');

    const convId = frames.find((f) => f.event === 'conversation')!.data.conversationId as string;

    // User B cannot continue User A's conversation via /api/chat/stream (403 pre-SSE)
    const crossRes = await app.inject({
      method: 'POST',
      url: '/api/chat/stream',
      headers: { authorization: `Bearer ${userB.token}` },
      payload: { conversationId: convId, message: 'view cart', mode: 'basic' },
    });
    expect(crossRes.statusCode).toBe(403);

    // Persisted messages contain user + assistant with sanitized toolTraces
    const msgsRes = await app.inject({
      method: 'GET',
      url: `/api/conversations/${convId}/messages`,
      headers: { authorization: `Bearer ${userA.token}` },
    });
    expect(msgsRes.statusCode).toBe(200);
    const msgs = msgsRes.json().messages as Array<{ role: string; toolTraces: unknown[] }>;
    expect(msgs.some((m) => m.role === 'user')).toBe(true);
    const assistant = msgs.find((m) => m.role === 'assistant');
    expect(assistant).toBeDefined();
    expect(assistant!.toolTraces.length).toBeGreaterThan(0);
  });

  it('preserves existing /mcp endpoint with all 8 exact tools alongside Phase 4B-1 routes', async () => {
    const userA = await createSession();
    const client = new Client({ name: 'phase4b1-mcp-check', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: { authorization: `Bearer ${userA.token}` },
      },
    });
    await client.connect(transport);
    try {
      const list = await client.listTools();
      expect(list.tools.map((t) => t.name).sort()).toEqual([...MCP_REQUIRED_TOOL_NAMES].sort());
    } finally {
      await client.close();
    }
  });

  it('emits delta_reset over real HTTP SSE and hides raw provider error messages on mid-turn fallback', async () => {
    const loaded = loadCanonicalDataset();
    const localAuth = new InMemoryAuthStore();
    const localCommerce = new InMemoryCommerceStore(localAuth, loaded.restaurants, loaded.dishes);
    const localChat = new InMemoryChatStore();

    const failingApp = buildApp({
      authStore: localAuth,
      commerceStore: localCommerce,
      chatStore: localChat,
      agentProvider: {
        id: 'gemini:gemini-helium',
        mode: 'llm',
        async runTurn(params) {
          params.emitEvent({ type: 'delta', data: { text: 'Partial draft...' } });
          throw new Error('RAW_UPSTREAM_STACK_SECRET_TOKEN_XYZ');
        },
      },
    });
    const localUrl = await failingApp.listen({ port: 0, host: '127.0.0.1' });

    try {
      const tokenRes = await failingApp.inject({
        method: 'POST',
        url: '/api/eval/token',
        payload: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 600 },
      });
      const token = tokenRes.json().token as string;

      const sseRes = await fetch(`${localUrl}/api/chat/stream`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: 'help', mode: 'llm' }),
      });

      expect(sseRes.status).toBe(200);
      const rawBody = await sseRes.text();
      expect(rawBody).not.toContain('RAW_UPSTREAM_STACK_SECRET_TOKEN_XYZ');

      const frames = parseSseFrames(rawBody);
      const resetIdx = frames.findIndex((f) => f.event === 'delta_reset');
      const firstDeltaIdx = frames.findIndex((f) => f.event === 'delta');
      expect(firstDeltaIdx).toBeGreaterThanOrEqual(0);
      expect(resetIdx).toBeGreaterThan(firstDeltaIdx);
      expect(frames[frames.length - 1].event).toBe('done');
    } finally {
      await failingApp.close();
    }
  });
});
