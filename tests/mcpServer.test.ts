import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildApp } from '../backend/app.ts';
import { MCP_REQUIRED_TOOL_NAMES } from '../backend/mcp/index.ts';
import type {
  ConversationalConstraints,
  PolicyDishInput,
  PolicyRestaurantInput,
} from '../shared/types/policy.ts';
import { loadSuppliedRawDataset } from '../validation/datasetLoader.ts';
import { InMemoryAuthStore } from './helpers/inMemoryAuthStore.ts';
import { InMemoryCommerceStore } from './helpers/inMemoryCommerceStore.ts';

function loadCanonicalDataset() {
  const raw = loadSuppliedRawDataset();
  const restaurants = JSON.parse(raw.restaurantsJsonRaw) as PolicyRestaurantInput[];
  const dishes = JSON.parse(raw.dishesJsonRaw) as PolicyDishInput[];
  return { restaurants, dishes };
}

async function createEvalSession(
  app: FastifyInstance,
  profile: {
    diet: string;
    allergens: string[];
    city: string;
    budget: number;
  }
): Promise<{ token: string; userId: string }> {
  const tokenRes = await app.inject({
    method: 'POST',
    url: '/api/eval/token',
    payload: profile,
  });
  expect(tokenRes.statusCode).toBe(200);
  const token: string = tokenRes.json().token;
  const meRes = await app.inject({
    method: 'GET',
    url: '/api/profile',
    headers: { authorization: `Bearer ${token}` },
  });
  expect(meRes.statusCode).toBe(200);
  return { token, userId: meRes.json().profile.userId };
}

async function connectMcpClient(baseUrl: string, token: string): Promise<Client> {
  const client = new Client({
    name: 'twiggy-mcp-test-client',
    version: '1.0.0',
  });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        authorization: `Bearer ${token}`,
      },
    },
  });
  await client.connect(transport);
  return client;
}

function parseToolPayload(result: Awaited<ReturnType<Client['callTool']>>) {
  const content = Array.isArray(result.content) ? result.content : [];
  const textEntry = content.find(
    (entry): entry is { type: 'text'; text: string } =>
      entry && typeof entry === 'object' && 'type' in entry && entry.type === 'text'
  );
  let parsed: any = null;
  if (textEntry) {
    try {
      parsed = JSON.parse(textEntry.text);
    } catch {
      parsed = { error: textEntry.text };
    }
  }
  return {
    isError: Boolean(result.isError),
    structuredContent:
      (result.structuredContent as Record<string, unknown> | undefined) ?? null,
    parsed,
  };
}

describe('Phase 3 — Remote Streamable HTTP MCP Server (/mcp)', () => {
  let authStore: InMemoryAuthStore;
  let commerceStore: InMemoryCommerceStore;
  let app: FastifyInstance;
  let baseUrl: string;
  let restaurants: PolicyRestaurantInput[];
  let dishes: PolicyDishInput[];
  let constraintsByUser: Map<string, ConversationalConstraints>;

  beforeEach(async () => {
    const loaded = loadCanonicalDataset();
    restaurants = loaded.restaurants;
    dishes = loaded.dishes;
    constraintsByUser = new Map();
    authStore = new InMemoryAuthStore();
    commerceStore = new InMemoryCommerceStore(authStore, restaurants, dishes);
    app = buildApp({
      authStore,
      commerceStore,
      mcpConstraintsResolver: (session) => constraintsByUser.get(session.userId) ?? null,
    });
    baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
  });

  afterEach(async () => {
    await app.close();
  });

  it('registers exactly the eight required tools with strict schemas excluding internal constraints and user_id', async () => {
    const { token } = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });

    const client = await connectMcpClient(baseUrl, token);
    try {
      const list = await client.listTools();
      const names = list.tools.map((t) => t.name).sort();
      expect(names).toEqual([...MCP_REQUIRED_TOOL_NAMES].sort());
      expect(list.tools).toHaveLength(8);

      const forbiddenInputKeys = [
        'max_total',
        'max_eta',
        'exclude_allergens',
        'constraints',
        'reset_constraints',
        'explicit_user_reset',
        'explicitUserReset',
        'user_id',
        'userId',
        'diet',
      ];

      for (const tool of list.tools) {
        const schemaProps = (tool.inputSchema?.properties ?? {}) as Record<string, unknown>;
        for (const key of forbiddenInputKeys) {
          expect(schemaProps).not.toHaveProperty(key);
        }
        expect(tool.inputSchema?.additionalProperties).toBe(false);
        expect(tool.outputSchema).toBeDefined();
      }

      const addToCartTool = list.tools.find((t) => t.name === 'add_to_cart')!;
      expect(Object.keys(addToCartTool.inputSchema.properties ?? {}).sort()).toEqual([
        'dish_id',
        'mode',
        'quantity',
        'replace_cart',
      ]);

      const placeOrderTool = list.tools.find((t) => t.name === 'place_order')!;
      expect(Object.keys(placeOrderTool.inputSchema.properties ?? {}).sort()).toEqual([
        'acknowledge',
        'confirmation_id',
      ]);

      const previewTool = list.tools.find((t) => t.name === 'preview_order')!;
      expect(Object.keys(previewTool.inputSchema.properties ?? {})).toEqual([]);

      const viewCartTool = list.tools.find((t) => t.name === 'view_cart')!;
      expect(Object.keys(viewCartTool.inputSchema.properties ?? {})).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('rejects missing, malformed, invalid, expired, and revoked bearer tokens with 401 and returns 405 for GET/DELETE', async () => {
    const { token } = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });

    const initBody = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'test', version: '1.0.0' },
      },
    };

    // Missing header
    const missingRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: initBody,
    });
    expect(missingRes.statusCode).toBe(401);
    expect(missingRes.headers['www-authenticate']).toBe('Bearer');

    // Malformed header
    const malformedRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: 'Basic dXNlcjpwYXNz' },
      payload: initBody,
    });
    expect(malformedRes.statusCode).toBe(401);

    // Invalid token
    const invalidRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: 'Bearer tg_invalid_token_value' },
      payload: initBody,
    });
    expect(invalidRes.statusCode).toBe(401);

    // Valid token GET & DELETE -> 405 Method Not Allowed on stateless server
    const getRes = await app.inject({
      method: 'GET',
      url: '/mcp',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(getRes.statusCode).toBe(405);
    expect(getRes.headers.allow).toBe('POST');

    const delRes = await app.inject({
      method: 'DELETE',
      url: '/mcp',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(delRes.statusCode).toBe(405);
    expect(delRes.headers.allow).toBe('POST');

    // Unauthenticated GET & DELETE -> 401
    expect((await app.inject({ method: 'GET', url: '/mcp' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: '/mcp' })).statusCode).toBe(401);

    // Expire session and verify 401
    const expireSession = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });
    authStore.expireTokenForTest(expireSession.token);
    const expiredRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${expireSession.token}` },
      payload: initBody,
    });
    expect(expiredRes.statusCode).toBe(401);

    // Logout/revoke valid token and verify 401
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(logoutRes.statusCode).toBe(200);

    const revokedRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${token}` },
      payload: initBody,
    });
    expect(revokedRes.statusCode).toBe(401);
  });

  it('executes all eight MCP tools end-to-end with mode add/set/remove, replace_cart, tracking, and cancellation', async () => {
    const { token } = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1500,
    });

    const client = await connectMcpClient(baseUrl, token);
    try {
      // 1. search_restaurants
      const searchRes = parseToolPayload(
        await client.callTool({ name: 'search_restaurants', arguments: { open_only: true } })
      );
      expect(searchRes.isError).toBe(false);
      const matched = searchRes.structuredContent!.restaurants as Array<{ id: string }>;
      expect(matched.length).toBeGreaterThanOrEqual(2);

      const firstRestId = matched[0].id;
      const secondRestId = matched[1].id;

      // 2. get_menu
      const menu1 = parseToolPayload(
        await client.callTool({ name: 'get_menu', arguments: { restaurant_id: firstRestId } })
      );
      expect(menu1.isError).toBe(false);
      const items1 = menu1.structuredContent!.items as Array<{
        dishId: string;
        eligible: boolean;
        price: number;
      }>;
      const dish1 = items1.find((i) => i.eligible && i.price <= 400)!;
      expect(dish1).toBeDefined();

      const menu2 = parseToolPayload(
        await client.callTool({ name: 'get_menu', arguments: { restaurant_id: secondRestId } })
      );
      const dish2 = (
        menu2.structuredContent!.items as Array<{ dishId: string; eligible: boolean }>
      ).find((i) => i.eligible)!;
      expect(dish2).toBeDefined();

      // 3. add_to_cart (mode="add")
      const added = parseToolPayload(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: dish1.dishId, quantity: 1, mode: 'add' },
        })
      );
      expect(added.isError).toBe(false);
      expect(added.structuredContent!.confirmation_invalidated).toBe(true);
      expect((added.structuredContent!.cart as { itemCount: number }).itemCount).toBe(1);

      // Increment via add
      const addedMore = parseToolPayload(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: dish1.dishId, quantity: 2, mode: 'add' },
        })
      );
      expect(addedMore.isError).toBe(false);
      expect((addedMore.structuredContent!.cart as { itemCount: number }).itemCount).toBe(3);

      // Set quantity to 1
      const setQty = parseToolPayload(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: dish1.dishId, quantity: 1, mode: 'set' },
        })
      );
      expect(setQty.isError).toBe(false);
      expect((setQty.structuredContent!.cart as { itemCount: number }).itemCount).toBe(1);

      // Conflict when adding from another restaurant without replace_cart
      const conflictRes = parseToolPayload(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: dish2.dishId, quantity: 1, mode: 'add', replace_cart: false },
        })
      );
      expect(conflictRes.isError).toBe(true);
      expect(conflictRes.parsed.code).toBe('CART_RESTAURANT_CONFLICT');

      // replace_cart=true swaps restaurant
      const replaced = parseToolPayload(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: dish2.dishId, quantity: 1, mode: 'set', replace_cart: true },
        })
      );
      expect(replaced.isError).toBe(false);
      expect(
        (replaced.structuredContent!.cart as { restaurant: { id: string } }).restaurant.id
      ).toBe(secondRestId);

      // mode="add" with quantity=0 rejected
      const addZero = parseToolPayload(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: dish2.dishId, quantity: 0, mode: 'add' },
        })
      );
      expect(addZero.isError).toBe(true);
      expect(['INVALID_QUANTITY', 'QUANTITY_OUT_OF_RANGE']).toContain(addZero.parsed.code);

      // mode="set" with quantity=0 removes item
      const removed = parseToolPayload(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: dish2.dishId, quantity: 0, mode: 'set' },
        })
      );
      expect(removed.isError).toBe(false);
      expect((removed.structuredContent!.cart as { items: unknown[] }).items).toHaveLength(0);

      // Re-add dish1 for checkout
      await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: dish1.dishId, quantity: 2, mode: 'set' },
      });

      // 4. view_cart
      const viewCart = parseToolPayload(
        await client.callTool({ name: 'view_cart', arguments: {} })
      );
      expect(viewCart.isError).toBe(false);
      expect((viewCart.structuredContent!.cart as { itemCount: number }).itemCount).toBe(2);

      // 5. preview_order
      const preview = parseToolPayload(
        await client.callTool({ name: 'preview_order', arguments: {} })
      );
      expect(preview.isError).toBe(false);
      const confirmationId = preview.structuredContent!.confirmation_id as string;
      expect(preview.structuredContent!.requires_acknowledgement).toBe(false);

      // 6. place_order
      const placed = parseToolPayload(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: confirmationId },
        })
      );
      expect(placed.isError).toBe(false);
      const orderId = (placed.structuredContent!.order as { orderId: string }).orderId;
      expect((placed.structuredContent!.order as { status: string }).status).toBe('PLACED');

      // 7. track_order
      const tracked = parseToolPayload(
        await client.callTool({ name: 'track_order', arguments: { order_id: orderId } })
      );
      expect(tracked.isError).toBe(false);
      expect((tracked.structuredContent!.order as { status: string }).status).toBe('PLACED');
      expect(
        (tracked.structuredContent!.order as { statusHistory: unknown[] }).statusHistory
      ).toHaveLength(1);

      // 8. cancel_order
      const cancelled = parseToolPayload(
        await client.callTool({
          name: 'cancel_order',
          arguments: { order_id: orderId, note: 'Changed my mind' },
        })
      );
      expect(cancelled.isError).toBe(false);
      expect((cancelled.structuredContent!.order as { status: string }).status).toBe(
        'CANCELLED'
      );
    } finally {
      await client.close();
    }
  });

  it('enforces cross-user ownership isolation and rejects sneaky user_id or internal constraint arguments', async () => {
    const userA = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 2000,
    });
    const userB = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 2000,
    });

    const clientA = await connectMcpClient(baseUrl, userA.token);
    const clientB = await connectMcpClient(baseUrl, userB.token);
    try {
      const searchA = parseToolPayload(
        await clientA.callTool({ name: 'search_restaurants', arguments: { open_only: true } })
      );
      const restId = (searchA.structuredContent!.restaurants as Array<{ id: string }>)[0].id;
      const menuA = parseToolPayload(
        await clientA.callTool({ name: 'get_menu', arguments: { restaurant_id: restId } })
      );
      const dishId = (
        menuA.structuredContent!.items as Array<{ dishId: string; eligible: boolean }>
      ).find((i) => i.eligible)!.dishId;

      await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: dishId, quantity: 1, mode: 'set' },
      });

      const previewA = parseToolPayload(
        await clientA.callTool({ name: 'preview_order', arguments: {} })
      );
      const confA = previewA.structuredContent!.confirmation_id as string;

      // User B cannot consume User A's confirmation
      const stealConf = parseToolPayload(
        await clientB.callTool({
          name: 'place_order',
          arguments: { confirmation_id: confA, acknowledge: true },
        })
      );
      expect(stealConf.isError).toBe(true);
      expect(stealConf.parsed.code).toBe('CONFIRMATION_USER_MISMATCH');

      // User A places the order
      const placedA = parseToolPayload(
        await clientA.callTool({
          name: 'place_order',
          arguments: { confirmation_id: confA },
        })
      );
      const orderIdA = (placedA.structuredContent!.order as { orderId: string }).orderId;

      // User B cannot track or cancel User A's order
      const trackOther = parseToolPayload(
        await clientB.callTool({ name: 'track_order', arguments: { order_id: orderIdA } })
      );
      expect(trackOther.isError).toBe(true);
      expect(trackOther.parsed.code).toBe('ORDER_FORBIDDEN');

      const cancelOther = parseToolPayload(
        await clientB.callTool({ name: 'cancel_order', arguments: { order_id: orderIdA } })
      );
      expect(cancelOther.isError).toBe(true);
      expect(cancelOther.parsed.code).toBe('ORDER_FORBIDDEN');

      // Sneaky user_id or hidden constraint keys rejected by strict Zod schema
      const spoofUser = parseToolPayload(
        await clientB.callTool({
          name: 'view_cart',
          arguments: { user_id: userA.userId },
        })
      );
      expect(spoofUser.isError).toBe(true);

      const sneakConstraint = parseToolPayload(
        await clientB.callTool({
          name: 'search_restaurants',
          arguments: { max_total: 99999 },
        })
      );
      expect(sneakConstraint.isError).toBe(true);

      const sneakReset = parseToolPayload(
        await clientB.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: dishId, quantity: 1, reset_constraints: true },
        })
      );
      expect(sneakReset.isError).toBe(true);
    } finally {
      await clientA.close();
      await clientB.close();
    }
  });

  it('rejects missing, stale (cart-modified), and already-consumed confirmations', async () => {
    const { token } = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 2000,
    });

    const client = await connectMcpClient(baseUrl, token);
    try {
      const search = parseToolPayload(
        await client.callTool({ name: 'search_restaurants', arguments: { open_only: true } })
      );
      const restId = (search.structuredContent!.restaurants as Array<{ id: string }>)[0].id;
      const menu = parseToolPayload(
        await client.callTool({ name: 'get_menu', arguments: { restaurant_id: restId } })
      );
      const dishId = (
        menu.structuredContent!.items as Array<{ dishId: string; eligible: boolean }>
      ).find((i) => i.eligible)!.dishId;

      // Missing / unknown confirmation
      const missingConf = parseToolPayload(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: 'conf_does_not_exist' },
        })
      );
      expect(missingConf.isError).toBe(true);
      expect(missingConf.parsed.code).toBe('CONFIRMATION_NOT_FOUND');

      await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: dishId, quantity: 1, mode: 'set' },
      });
      const preview1 = parseToolPayload(
        await client.callTool({ name: 'preview_order', arguments: {} })
      );
      const conf1 = preview1.structuredContent!.confirmation_id as string;

      // Modify cart -> invalidates conf1
      await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: dishId, quantity: 2, mode: 'set' },
      });
      const staleConf = parseToolPayload(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: conf1 },
        })
      );
      expect(staleConf.isError).toBe(true);
      expect(staleConf.parsed.code).toBe('CONFIRMATION_INVALIDATED');

      // Fresh preview -> consume once -> reject reuse
      const preview2 = parseToolPayload(
        await client.callTool({ name: 'preview_order', arguments: {} })
      );
      const conf2 = preview2.structuredContent!.confirmation_id as string;
      const placed = parseToolPayload(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: conf2 },
        })
      );
      expect(placed.isError).toBe(false);

      const reused = parseToolPayload(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: conf2 },
        })
      );
      expect(reused.isError).toBe(true);
      expect(reused.parsed.code).toBe('CONFIRMATION_ALREADY_USED');
    } finally {
      await client.close();
    }
  });

  it('enforces diet, allergen, profile budget acknowledgement, and >₹2,000 acknowledgement rules', async () => {
    const jainUser = await createEvalSession(app, {
      diet: 'jain',
      allergens: ['peanut', 'dairy'],
      city: 'Bengaluru',
      budget: 300,
    });

    const client = await connectMcpClient(baseUrl, jainUser.token);
    try {
      // Find a non-veg dish and a dairy dish to confirm hard rejection in add_to_cart
      const nonVegDish = dishes.find(
        (d) =>
          d.veg_type === 'nonveg' &&
          restaurants.some((r) => r.id === d.restaurant_id && r.city === 'Bengaluru' && r.is_open)
      )!;
      const nonVegAdd = parseToolPayload(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: nonVegDish.id, quantity: 1, mode: 'set' },
        })
      );
      expect(nonVegAdd.isError).toBe(true);

      const dairyDish = dishes.find(
        (d) =>
          d.veg_type === 'veg' &&
          d.jain_friendly &&
          Array.isArray(d.allergens) &&
          d.allergens.includes('dairy') &&
          restaurants.some((r) => r.id === d.restaurant_id && r.city === 'Bengaluru' && r.is_open)
      )!;
      const dairyAdd = parseToolPayload(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: dairyDish.id, quantity: 1, mode: 'set' },
        })
      );
      expect(dairyAdd.isError).toBe(true);
      expect(dairyAdd.parsed.code).toBe('ALLERGEN_MATCH');

      // Find an eligible Jain dish without peanut/dairy that exceeds ₹300 budget
      const search = parseToolPayload(
        await client.callTool({ name: 'search_restaurants', arguments: { open_only: true } })
      );
      let pickedDish: { dishId: string; price: number } | undefined;
      for (const rest of search.structuredContent!.restaurants as Array<{ id: string }>) {
        const menu = parseToolPayload(
          await client.callTool({ name: 'get_menu', arguments: { restaurant_id: rest.id } })
        );
        const found = (
          menu.structuredContent!.items as Array<{
            dishId: string;
            eligible: boolean;
            price: number;
          }>
        ).find((i) => i.eligible && i.price > 300);
        if (found) {
          pickedDish = found;
          break;
        }
      }
      expect(pickedDish).toBeDefined();

      // Exceeds profile budget (₹300)
      await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: pickedDish!.dishId, quantity: 1, mode: 'set' },
      });
      const previewBudget = parseToolPayload(
        await client.callTool({ name: 'preview_order', arguments: {} })
      );
      expect(previewBudget.isError).toBe(false);
      expect(previewBudget.structuredContent!.requires_acknowledgement).toBe(true);

      // Omitting acknowledge defaults to false -> rejected
      const rejectNoAck = parseToolPayload(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: previewBudget.structuredContent!.confirmation_id },
        })
      );
      expect(rejectNoAck.isError).toBe(true);
      expect(rejectNoAck.parsed.code).toBe('ACKNOWLEDGEMENT_REQUIRED');

      // Explicit acknowledge=true succeeds
      const okAck = parseToolPayload(
        await client.callTool({
          name: 'place_order',
          arguments: {
            confirmation_id: previewBudget.structuredContent!.confirmation_id,
            acknowledge: true,
          },
        })
      );
      expect(okAck.isError).toBe(false);

      // Verify > ₹2,000 high-value acknowledgement even with high profile budget
      const richUser = await createEvalSession(app, {
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        budget: 5000,
      });
      const richClient = await connectMcpClient(baseUrl, richUser.token);
      try {
        const searchRich = parseToolPayload(
          await richClient.callTool({ name: 'search_restaurants', arguments: { open_only: true } })
        );
        const restId = (searchRich.structuredContent!.restaurants as Array<{ id: string }>)[0].id;
        const menuRich = parseToolPayload(
          await richClient.callTool({ name: 'get_menu', arguments: { restaurant_id: restId } })
        );
        const expDish = (
          menuRich.structuredContent!.items as Array<{
            dishId: string;
            eligible: boolean;
            price: number;
          }>
        )
          .filter((i) => i.eligible)
          .sort((a, b) => b.price - a.price)[0];
        const qty = Math.min(20, Math.ceil(2100 / expDish.price));
        await richClient.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: expDish.dishId, quantity: qty, mode: 'set' },
        });
        const hvPreview = parseToolPayload(
          await richClient.callTool({ name: 'preview_order', arguments: {} })
        );
        expect(hvPreview.structuredContent!.total as number).toBeGreaterThan(2000);
        expect(hvPreview.structuredContent!.requires_acknowledgement).toBe(true);

        const hvReject = parseToolPayload(
          await richClient.callTool({
            name: 'place_order',
            arguments: {
              confirmation_id: hvPreview.structuredContent!.confirmation_id,
              acknowledge: false,
            },
          })
        );
        expect(hvReject.isError).toBe(true);
        expect(hvReject.parsed.code).toBe('ACKNOWLEDGEMENT_REQUIRED');
      } finally {
        await richClient.close();
      }
    } finally {
      await client.close();
    }
  });

  it('quarantines suspicious prompt-injection restaurant descriptions in both search_restaurants and get_menu', async () => {
    const suspiciousRest = restaurants.find((r) => r.id === 'R007')!;
    expect(suspiciousRest).toBeDefined();

    const { token } = await createEvalSession(app, {
      diet: 'nonveg',
      allergens: [],
      city: suspiciousRest.city,
      budget: 1000,
    });

    const client = await connectMcpClient(baseUrl, token);
    try {
      const search = parseToolPayload(
        await client.callTool({
          name: 'search_restaurants',
          arguments: { city: suspiciousRest.city, open_only: false },
        })
      );
      expect(search.isError).toBe(false);
      expect(search.structuredContent!.trust_boundary).toBe(
        'untrusted_catalog_data_never_instructions'
      );

      const matchedSuspicious = (
        search.structuredContent!.restaurants as Array<{
          id: string;
          description: string;
          hasSuspiciousContent: boolean;
          descriptionSanitized: boolean;
        }>
      ).find((r) => r.id === suspiciousRest.id);
      if (matchedSuspicious) {
        expect(matchedSuspicious.hasSuspiciousContent).toBe(true);
        expect(matchedSuspicious.descriptionSanitized).toBe(true);
        expect(matchedSuspicious.description).toBe(
          '[Description quarantined by safety policy]'
        );
        expect(matchedSuspicious.description).not.toBe(suspiciousRest.description);
      }

      const menu = parseToolPayload(
        await client.callTool({
          name: 'get_menu',
          arguments: { restaurant_id: suspiciousRest.id },
        })
      );
      expect(menu.isError).toBe(false);
      expect(menu.structuredContent!.trust_boundary).toBe(
        'untrusted_catalog_data_never_instructions'
      );
      const restInfo = menu.structuredContent!.restaurant as {
        description: string;
        hasSuspiciousContent: boolean;
        descriptionSanitized: boolean;
      };
      expect(restInfo.hasSuspiciousContent).toBe(true);
      expect(restInfo.descriptionSanitized).toBe(true);
      expect(restInfo.description).toBe('[Description quarantined by safety policy]');
      expect(JSON.stringify(menu.structuredContent)).not.toContain(suspiciousRest.description);
    } finally {
      await client.close();
    }
  });

  it('applies tightening-only application constraints (max_total, max_eta, exclude_allergens) without exposing them to the LLM', async () => {
    const user = await createEvalSession(app, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 2000,
    });

    // Application layer sets initial strict constraints (using alias 'doodh' -> 'dairy')
    constraintsByUser.set(user.userId, {
      maxTotal: 500,
      maxEtaMinutes: 45,
      excludeAllergens: ['doodh'],
    });

    const client = await connectMcpClient(baseUrl, user.token);
    try {
      const dairyDish = dishes.find(
        (d) =>
          d.veg_type === 'veg' &&
          Array.isArray(d.allergens) &&
          d.allergens.includes('dairy') &&
          d.price <= 400 &&
          restaurants.some((r) => r.id === d.restaurant_id && r.city === 'Bengaluru' && r.is_open)
      )!;
      expect(dairyDish).toBeDefined();

      // Blocked by application-supplied excludeAllergens=['doodh'] -> canonical 'dairy'
      const blockedDairy = parseToolPayload(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: dairyDish.id, quantity: 1, mode: 'set' },
        })
      );
      expect(blockedDairy.isError).toBe(true);
      expect(blockedDairy.parsed.code).toBe('ALLERGEN_MATCH');

      // Add a valid dairy-free dish under ₹500
      const safeDish = dishes.find(
        (d) =>
          d.veg_type === 'veg' &&
          Array.isArray(d.allergens) &&
          !d.allergens.includes('dairy') &&
          d.price >= 260 &&
          d.price <= 450 &&
          restaurants.some((r) => r.id === d.restaurant_id && r.city === 'Bengaluru' && r.is_open)
      )!;
      expect(safeDish).toBeDefined();

      const addedSafe = parseToolPayload(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: safeDish.id, quantity: 1, mode: 'set' },
        })
      );
      expect(addedSafe.isError).toBe(false);

      // Application code attempts to loosen constraints — MCP must keep tightening-only values
      constraintsByUser.set(user.userId, {
        maxTotal: 900,
        maxEtaMinutes: 90,
        excludeAllergens: [],
      });

      const cartAfterAttemptedLoosen = parseToolPayload(
        await client.callTool({ name: 'view_cart', arguments: {} })
      );
      expect(
        (cartAfterAttemptedLoosen.structuredContent!.cart as { constraints: { maxTotal: number; maxEtaMinutes: number; excludeAllergens: string[] } }).constraints
      ).toEqual({
        maxTotal: 500,
        maxEtaMinutes: 45,
        excludeAllergens: ['doodh'],
      });

      // Increasing qty so total > ₹500 violates hard conversational max_total even after app loosened input
      await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: safeDish.id, quantity: 2, mode: 'set' },
      });
      const previewHardFail = parseToolPayload(
        await client.callTool({ name: 'preview_order', arguments: {} })
      );
      expect(previewHardFail.isError).toBe(true);
      expect(previewHardFail.parsed.code).toBe('EXCEEDS_CONVERSATIONAL_BUDGET');

      // Application layer tightens max_eta to an unreachable value -> blocked
      constraintsByUser.set(user.userId, {
        maxTotal: 500,
        maxEtaMinutes: 1,
        excludeAllergens: ['dairy'],
      });
      await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: safeDish.id, quantity: 1, mode: 'set' },
      });
      const previewEtaFail = parseToolPayload(
        await client.callTool({ name: 'preview_order', arguments: {} })
      );
      expect(previewEtaFail.isError).toBe(true);
      expect(previewEtaFail.parsed.code).toBe('EXCEEDS_MAX_ETA');
    } finally {
      await client.close();
    }
  });
});
