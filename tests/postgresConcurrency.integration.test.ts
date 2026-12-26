import { eq, inArray, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../backend/app.ts';
import { getDb, isDatabaseConfigured } from '../database/connection.ts';
import {
  carts,
  dishes,
  orderItems,
  orderPreviewConfirmations,
  orders,
  orderStatusHistory,
  restaurants,
  users,
} from '../database/schema.ts';
import type {
  CartDTO,
  OrderDTO,
  OrderPreviewResponse,
  RestaurantDiscoveryResponse,
  RestaurantMenuResponse,
} from '../shared/types/commerce.ts';

interface TableCounts {
  restaurants: number;
  dishes: number;
  users: number;
  carts: number;
  confirmations: number;
  orders: number;
  orderItems: number;
  orderStatusHistory: number;
}

async function countRows(table: Parameters<ReturnType<typeof getDb>['select']>[0] extends never ? never : any): Promise<number> {
  const db = getDb();
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(table);
  return Number(row?.count ?? 0);
}

async function snapshotTableCounts(): Promise<TableCounts> {
  const [
    restaurantCount,
    dishCount,
    userCount,
    cartCount,
    confirmationCount,
    orderCount,
    orderItemCount,
    historyCount,
  ] = await Promise.all([
    countRows(restaurants),
    countRows(dishes),
    countRows(users),
    countRows(carts),
    countRows(orderPreviewConfirmations),
    countRows(orders),
    countRows(orderItems),
    countRows(orderStatusHistory),
  ]);

  return {
    restaurants: restaurantCount,
    dishes: dishCount,
    users: userCount,
    carts: cartCount,
    confirmations: confirmationCount,
    orders: orderCount,
    orderItems: orderItemCount,
    orderStatusHistory: historyCount,
  };
}

/**
 * Live Neon PostgreSQL concurrency & idempotency integration test.
 * Uses the real DrizzleAuthStore + DrizzleCommerceStore wired in buildApp().
 * Automatically skipped in shells where DATABASE_URL is not injected.
 */
describe.skipIf(!isDatabaseConfigured())(
  'Phase 2C — PostgreSQL Concurrency & Duplicate Placement (DrizzleCommerceStore)',
  () => {
    it('consumes a preview confirmation exactly once under concurrent and sequential requests and cleans up safely', async () => {
      const db = getDb();
      const app = buildApp(); // Default stores: DrizzleAuthStore + DrizzleCommerceStore
      const countsBefore = await snapshotTableCounts();

      let syntheticUserId: string | null = null;
      const createdOrderIds: string[] = [];

      try {
        // Create isolated synthetic eval user
        const tokenRes = await app.inject({
          method: 'POST',
          url: '/api/eval/token',
          payload: {
            diet: 'veg',
            allergens: [],
            city: 'Bengaluru',
            budget: 2000,
          },
        });
        expect(tokenRes.statusCode).toBe(200);
        const { token } = tokenRes.json<{ token: string }>();
        const authHeaders = { authorization: `Bearer ${token}` };

        const profileRes = await app.inject({
          method: 'GET',
          url: '/api/profile',
          headers: authHeaders,
        });
        expect(profileRes.statusCode).toBe(200);
        syntheticUserId = profileRes.json<{ profile: { userId: string } }>().profile.userId;

        // Discover an open restaurant and an eligible veg dish
        const discoveryRes = await app.inject({
          method: 'GET',
          url: '/api/restaurants?city=Bengaluru&open_only=true',
          headers: authHeaders,
        });
        expect(discoveryRes.statusCode).toBe(200);
        const openRestaurant =
          discoveryRes.json<RestaurantDiscoveryResponse>().restaurants[0];
        expect(openRestaurant).toBeDefined();

        const menuRes = await app.inject({
          method: 'GET',
          url: `/api/restaurants/${openRestaurant.id}/menu`,
          headers: authHeaders,
        });
        expect(menuRes.statusCode).toBe(200);
        const dish = menuRes
          .json<RestaurantMenuResponse>()
          .items.find((item) => item.eligible && item.vegType === 'veg' && item.price <= 600);
        expect(dish).toBeDefined();

        // 1. Create a cart with valid items
        const cartRes = await app.inject({
          method: 'POST',
          url: '/api/cart/items',
          headers: authHeaders,
          payload: { dish_id: dish!.dishId, quantity: 2, mode: 'set' },
        });
        expect(cartRes.statusCode).toBe(200);
        expect(cartRes.json<{ cart: CartDTO }>().cart.items).toHaveLength(1);

        // 2. Generate one valid order preview
        const previewRes = await app.inject({
          method: 'POST',
          url: '/api/orders/preview',
          headers: authHeaders,
          payload: {},
        });
        expect(previewRes.statusCode).toBe(200);
        const confirmationId = previewRes.json<OrderPreviewResponse>().confirmation_id;

        // 3. Test 1 — Send two simultaneous POST /api/orders/place calls with the SAME confirmation ID
        const [placeA, placeB] = await Promise.all([
          app.inject({
            method: 'POST',
            url: '/api/orders/place',
            headers: authHeaders,
            payload: { confirmation_id: confirmationId, acknowledge: false },
          }),
          app.inject({
            method: 'POST',
            url: '/api/orders/place',
            headers: authHeaders,
            payload: { confirmation_id: confirmationId, acknowledge: false },
          }),
        ]);

        const responses = [placeA, placeB];
        const successes = responses.filter((r) => r.statusCode === 201);
        const conflicts = responses.filter((r) => r.statusCode === 409);

        expect(successes).toHaveLength(1);
        expect(conflicts).toHaveLength(1);
        expect(conflicts[0].json<{ code: string }>().code).toBe('CONFIRMATION_ALREADY_USED');

        const placedOrder = successes[0].json<{ order: OrderDTO }>().order;
        createdOrderIds.push(placedOrder.orderId);

        // Verify PostgreSQL rows directly
        const orderRows = await db
          .select()
          .from(orders)
          .where(eq(orders.confirmationId, confirmationId));
        expect(orderRows).toHaveLength(1);

        const itemRows = await db
          .select()
          .from(orderItems)
          .where(eq(orderItems.orderId, orderRows[0].id));
        expect(itemRows).toHaveLength(1);
        expect(itemRows[0].dishId).toBe(dish!.dishId);
        expect(itemRows[0].quantity).toBe(2);

        const historyRows = await db
          .select()
          .from(orderStatusHistory)
          .where(eq(orderStatusHistory.orderId, orderRows[0].id));
        expect(historyRows).toHaveLength(1);
        expect(historyRows[0].status).toBe('PLACED');

        const [confirmationRow] = await db
          .select()
          .from(orderPreviewConfirmations)
          .where(eq(orderPreviewConfirmations.id, confirmationId));
        expect(confirmationRow).toBeDefined();
        expect(confirmationRow.consumedAt).not.toBeNull();

        const userCartRows = await db
          .select()
          .from(carts)
          .where(eq(carts.userId, syntheticUserId));
        expect(userCartRows).toHaveLength(0);

        // 4. Test 2 — Sequential duplicate placement with the SAME confirmation ID
        const duplicateRes = await app.inject({
          method: 'POST',
          url: '/api/orders/place',
          headers: authHeaders,
          payload: { confirmation_id: confirmationId, acknowledge: false },
        });
        expect(duplicateRes.statusCode).toBe(409);
        expect(duplicateRes.json<{ code: string }>().code).toBe('CONFIRMATION_ALREADY_USED');

        const orderRowsAfterDup = await db
          .select()
          .from(orders)
          .where(eq(orders.confirmationId, confirmationId));
        expect(orderRowsAfterDup).toHaveLength(1);
      } finally {
        // 5. Test 3 — Scoped FK-ordered cleanup strictly for this synthetic eval user
        if (syntheticUserId) {
          if (createdOrderIds.length > 0) {
            // Cascades order_items and order_status_history
            await db.delete(orders).where(inArray(orders.id, createdOrderIds));
          }
          // Defensive delete for any order tied to this synthetic user
          await db.delete(orders).where(eq(orders.userId, syntheticUserId));
          await db
            .delete(orderPreviewConfirmations)
            .where(eq(orderPreviewConfirmations.userId, syntheticUserId));
          // Cascades cart_items
          await db.delete(carts).where(eq(carts.userId, syntheticUserId));
          // Cascades auth_sessions, user_profiles, auth_credentials
          await db.delete(users).where(eq(users.id, syntheticUserId));
        }
        await app.close();
      }

      // Confirm exact table counts match pre-test baseline and dataset is intact
      const countsAfter = await snapshotTableCounts();
      expect(countsAfter).toEqual(countsBefore);
    });
  }
);
