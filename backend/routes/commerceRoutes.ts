import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { extractBearerToken } from '../auth/security.ts';
import {
  AuthUnauthorizedError,
  type AuthStore,
} from '../auth/store.ts';
import {
  CommerceError,
  CommerceForbiddenError,
  CommerceValidationError,
  type CommerceStore,
} from '../commerce/index.ts';
import type {
  AddToCartRequestPayload,
  OrderPreviewRequestPayload,
  PlaceOrderRequestPayload,
  UpdateCartItemRequestPayload,
} from '../../shared/types/commerce.ts';

function handleCommerceError(error: unknown, reply: FastifyReply) {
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

function rejectSpoofedBodyUserId(
  body: unknown,
  authenticatedUserId: string
): void {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return;
  }
  const record = body as Record<string, unknown>;
  const candidate = record.userId ?? record.user_id;
  if (candidate !== undefined && candidate !== authenticatedUserId) {
    throw new CommerceForbiddenError(
      'Cannot act on behalf of another user identity.',
      'USER_IDENTITY_MISMATCH'
    );
  }
}

function parseOptionalNumberQuery(
  raw: string | undefined,
  field: string
): number | undefined {
  if (raw === undefined || raw.trim() === '') {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new CommerceValidationError(`Query parameter "${field}" must be a valid number.`);
  }
  return parsed;
}

function parseOptionalBooleanQuery(
  raw: string | undefined,
  field: string
): boolean | undefined {
  if (raw === undefined || raw.trim() === '') {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  throw new CommerceValidationError(`Query parameter "${field}" must be a boolean.`);
}

function parseExcludeAllergensQuery(raw: string | string[] | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const parts = Array.isArray(raw) ? raw : raw.split(',');
  return parts.map((item) => item.trim()).filter((item) => item.length > 0);
}

interface RestaurantsQuery {
  city?: string;
  cuisine?: string;
  q?: string;
  query?: string;
  diet?: string;
  max_price?: string;
  min_rating?: string;
  max_eta?: string;
  open_only?: string;
  max_total?: string;
  exclude_allergens?: string | string[];
}

export function registerCommerceRoutes(
  app: FastifyInstance,
  authStore: AuthStore,
  commerceStore: CommerceStore
): void {
  const requireAuth = async (request: FastifyRequest, reply: FastifyReply) => {
    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      return reply.code(401).send({ error: 'Missing or malformed Authorization Bearer token.' });
    }
    try {
      request.authSession = await authStore.authenticateToken(token);
    } catch (error) {
      return handleCommerceError(error, reply);
    }
  };

  app.get<{ Querystring: RestaurantsQuery }>(
    '/api/restaurants',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const q = request.query;
        const maxPrice = parseOptionalNumberQuery(q.max_price, 'max_price');
        const maxTotal = parseOptionalNumberQuery(q.max_total, 'max_total');
        const minRating = parseOptionalNumberQuery(q.min_rating, 'min_rating');
        const maxEta = parseOptionalNumberQuery(q.max_eta, 'max_eta');
        const openOnly = parseOptionalBooleanQuery(q.open_only, 'open_only');
        const excludeAllergens = parseExcludeAllergensQuery(q.exclude_allergens);

        const result = await commerceStore.discoverRestaurants(
          request.authSession!.userId,
          {
            city: q.city,
            cuisine: q.cuisine,
            query: q.q ?? q.query,
            diet: q.diet,
            maxPrice,
            minRating,
            maxEta,
            openOnly,
            constraints:
              maxTotal !== undefined ||
              maxEta !== undefined ||
              excludeAllergens !== undefined
                ? {
                    maxTotal: maxTotal ?? null,
                    maxEtaMinutes: maxEta ?? null,
                    excludeAllergens: excludeAllergens ?? [],
                  }
                : undefined,
          }
        );

        return reply.code(200).send(result);
      } catch (error) {
        return handleCommerceError(error, reply);
      }
    }
  );

  app.get<{
    Params: { restaurantId: string };
    Querystring: { exclude_allergens?: string | string[] };
  }>(
    '/api/restaurants/:restaurantId/menu',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const excludeAllergens = parseExcludeAllergensQuery(
          request.query.exclude_allergens
        );
        const menu = await commerceStore.getRestaurantMenu(
          request.authSession!.userId,
          request.params.restaurantId,
          excludeAllergens
        );
        return reply.code(200).send(menu);
      } catch (error) {
        return handleCommerceError(error, reply);
      }
    }
  );

  app.get('/api/cart', { preHandler: requireAuth }, async (request, reply) => {
    try {
      const cart = await commerceStore.getCart(request.authSession!.userId);
      return reply.code(200).send({ cart });
    } catch (error) {
      return handleCommerceError(error, reply);
    }
  });

function parseBooleanFlag(value: unknown, fieldName: string): boolean {
  if (value === undefined) {
    return false;
  }
  if (typeof value !== 'boolean') {
    throw new CommerceValidationError(`${fieldName} must be a boolean.`);
  }
  return value;
}

function extractCartMutationConstraints(body: AddToCartRequestPayload | UpdateCartItemRequestPayload) {
  const nested = body.constraints;
  if (nested !== undefined && (typeof nested !== 'object' || nested === null || Array.isArray(nested))) {
    throw new CommerceValidationError('constraints must be an object.');
  }

  const maxTotal =
    body.max_total !== undefined ? body.max_total : nested?.maxTotal;
  const maxEtaMinutes =
    body.max_eta !== undefined ? body.max_eta : nested?.maxEtaMinutes;
  const excludeAllergens =
    body.exclude_allergens !== undefined
      ? body.exclude_allergens
      : nested?.excludeAllergens;

  const explicitUserReset =
    body.reset_constraints !== undefined
      ? parseBooleanFlag(body.reset_constraints, 'reset_constraints')
      : body.explicit_user_reset !== undefined
        ? parseBooleanFlag(body.explicit_user_reset, 'explicit_user_reset')
        : parseBooleanFlag(body.explicitUserReset, 'explicitUserReset');

  const hasConstraintFields =
    maxTotal !== undefined ||
    maxEtaMinutes !== undefined ||
    excludeAllergens !== undefined;

  return {
    constraints: hasConstraintFields
      ? {
          ...(maxTotal !== undefined ? { maxTotal } : {}),
          ...(maxEtaMinutes !== undefined ? { maxEtaMinutes } : {}),
          ...(excludeAllergens !== undefined ? { excludeAllergens } : {}),
        }
      : undefined,
    explicitUserReset,
  };
}

  app.post(
    '/api/cart/items',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        rejectSpoofedBodyUserId(request.body, request.authSession!.userId);
        const body = request.body as AddToCartRequestPayload | undefined;
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          throw new CommerceValidationError('Request body must be a JSON object.');
        }

        const dishId = body.dish_id ?? body.dishId ?? '';
        const replaceCart = body.replace_cart ?? body.replaceCart ?? false;
        const { constraints, explicitUserReset } = extractCartMutationConstraints(body);

        const cart = await commerceStore.mutateCartItem(
          request.authSession!.userId,
          {
            dishId,
            quantity: body.quantity,
            mode: body.mode ?? 'add',
            replaceCart,
            constraints,
            explicitUserReset,
          }
        );
        return reply.code(200).send({ cart });
      } catch (error) {
        return handleCommerceError(error, reply);
      }
    }
  );

  app.put<{ Params: { dishId: string } }>(
    '/api/cart/items/:dishId',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        rejectSpoofedBodyUserId(request.body, request.authSession!.userId);
        const body = request.body as UpdateCartItemRequestPayload | undefined;
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          throw new CommerceValidationError('Request body must be a JSON object.');
        }

        const replaceCart = body.replace_cart ?? body.replaceCart ?? false;
        const { constraints, explicitUserReset } = extractCartMutationConstraints(body);

        const cart = await commerceStore.mutateCartItem(
          request.authSession!.userId,
          {
            dishId: request.params.dishId,
            quantity: body.quantity,
            mode: body.mode ?? 'set',
            replaceCart,
            constraints,
            explicitUserReset,
          }
        );
        return reply.code(200).send({ cart });
      } catch (error) {
        return handleCommerceError(error, reply);
      }
    }
  );

  app.delete<{ Params: { dishId: string } }>(
    '/api/cart/items/:dishId',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const cart = await commerceStore.removeCartItem(
          request.authSession!.userId,
          request.params.dishId
        );
        return reply.code(200).send({ cart });
      } catch (error) {
        return handleCommerceError(error, reply);
      }
    }
  );

  app.delete('/api/cart', { preHandler: requireAuth }, async (request, reply) => {
    try {
      const cart = await commerceStore.clearCart(request.authSession!.userId);
      return reply.code(200).send({ cart });
    } catch (error) {
      return handleCommerceError(error, reply);
    }
  });

  app.post(
    '/api/orders/preview',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        rejectSpoofedBodyUserId(request.body, request.authSession!.userId);
        const preview = await commerceStore.previewOrder(
          request.authSession!.userId,
          (request.body as OrderPreviewRequestPayload | undefined) ?? null
        );
        return reply.code(200).send(preview);
      } catch (error) {
        return handleCommerceError(error, reply);
      }
    }
  );

  app.post(
    '/api/orders/place',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        rejectSpoofedBodyUserId(request.body, request.authSession!.userId);
        const order = await commerceStore.placeOrder(
          request.authSession!.userId,
          request.body as PlaceOrderRequestPayload
        );
        return reply.code(201).send({ order });
      } catch (error) {
        return handleCommerceError(error, reply);
      }
    }
  );

  app.get('/api/orders', { preHandler: requireAuth }, async (request, reply) => {
    try {
      const orders = await commerceStore.listOrders(request.authSession!.userId);
      return reply.code(200).send({ orders });
    } catch (error) {
      return handleCommerceError(error, reply);
    }
  });

  app.get<{ Params: { orderId: string } }>(
    '/api/orders/:orderId',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        const order = await commerceStore.getOrder(
          request.authSession!.userId,
          request.params.orderId
        );
        return reply.code(200).send({ order });
      } catch (error) {
        return handleCommerceError(error, reply);
      }
    }
  );

  app.post<{ Params: { orderId: string }; Body: { note?: string } | undefined }>(
    '/api/orders/:orderId/cancel',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        rejectSpoofedBodyUserId(request.body, request.authSession!.userId);
        const note =
          request.body && typeof request.body === 'object'
            ? request.body.note
            : undefined;
        const order = await commerceStore.cancelOrder(
          request.authSession!.userId,
          request.params.orderId,
          note
        );
        return reply.code(200).send({ order });
      } catch (error) {
        return handleCommerceError(error, reply);
      }
    }
  );

  app.post<{ Params: { orderId: string }; Body: { note?: string } | undefined }>(
    '/api/orders/:orderId/advance',
    { preHandler: requireAuth },
    async (request, reply) => {
      try {
        rejectSpoofedBodyUserId(request.body, request.authSession!.userId);
        const note =
          request.body && typeof request.body === 'object'
            ? request.body.note
            : undefined;
        const order = await commerceStore.advanceOrderStatus(
          request.authSession!.userId,
          request.params.orderId,
          note
        );
        return reply.code(200).send({ order });
      } catch (error) {
        return handleCommerceError(error, reply);
      }
    }
  );
}
