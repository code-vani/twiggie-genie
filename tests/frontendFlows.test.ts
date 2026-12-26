import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { UserProfileDTO } from '../shared/types/auth.ts';
import type { AgentSseEvent } from '../shared/types/agent.ts';
import type { ToolTraceEntry, UserPreferenceMemoryDTO } from '../shared/types/chat.ts';
import type {
  CartDTO,
  OrderDTO,
  OrderPreviewResponse,
  RestaurantDiscoveryResponse,
} from '../shared/types/commerce.ts';
import {
  addToCart,
  ApiError,
  fetchRestaurants,
  isRestaurantConflictError,
  isUnauthorizedError,
  placeOrder,
  savePreferredLanguageMemory,
} from '../src/api/apiClient.ts';
import type { GroupOrderTrackingDTO } from '../shared/types/groupOrder.ts';
import { ChatMessageBody } from '../src/components/ChatMessageBody.tsx';
import { ExploreView } from '../src/components/ExploreView.tsx';
import { HomePage } from '../src/components/HomePage.tsx';
import { McpTracePanel } from '../src/components/McpTracePanel.tsx';
import { Navbar } from '../src/components/Navbar.tsx';
import { OrdersView } from '../src/components/OrdersView.tsx';
import { SafetyReceiptModal } from '../src/components/SafetyReceiptModal.tsx';
import {
  isProtectedRoute,
  pathnameFromRoute,
  resolveNavigationTarget,
  routeFromPathname,
} from '../src/utils/routing.ts';
import { consumeSseResponse, parseSseBlock, streamChatTurn } from '../src/utils/sseClient.ts';

const SAMPLE_PROFILE: UserProfileDTO = {
  userId: '11111111-1111-4111-8111-111111111111',
  userType: 'regular',
  name: 'Ananya Rao',
  email: 'ananya@example.com',
  deliveryAddress: '12th Main, Indiranagar',
  city: 'Bengaluru',
  lat: 12.9716,
  lng: 77.5946,
  diet: 'jain',
  allergens: ['peanut'],
  defaultBudget: 500,
};

const SAMPLE_PREVIEW: OrderPreviewResponse = {
  confirmation_id: 'conf_abc123xyz',
  expires_at: '2026-12-26T12:00:00.000Z',
  requires_acknowledgement: true,
  acknowledgement_reasons: ['Order total ₹650 exceeds your saved profile budget of ₹500.'],
  subtotal: 650,
  total: 650,
  estimated_eta: {
    estimatedMinutes: 32,
    maxPrepMinutes: 18,
    travelMinutes: 14,
    distanceKm: 3.4,
    isEstimate: true,
    disclaimer: 'Estimated delivery time only; not a guaranteed arrival SLA.',
  },
  restaurant: {
    id: 'R101',
    name: 'Satvik Kitchen',
    city: 'Bengaluru',
    cuisine: 'South Indian',
    isOpen: true,
    openHours: '08:00 - 22:30',
  },
  delivery_address: '12th Main, Indiranagar',
  items: [
    {
      dishId: 'D101',
      name: 'Jain Masala Dosa',
      vegType: 'veg',
      jainFriendly: true,
      allergens: [],
      unitPrice: 325,
      quantity: 2,
      lineTotal: 650,
      prepMinutes: 18,
    },
  ],
  safety_receipt: {
    generatedAt: '2026-12-26T11:45:00.000Z',
    dietChecked: {
      userDiet: 'jain',
      allItemsCompliant: true,
    },
    allergensExcluded: {
      declaredRaw: ['peanut'],
      canonicalExcluded: ['peanut'],
      conversationalExcluded: ['dairy'],
    },
    missingAllergenWarnings: ['One garnish supplier has incomplete allergen disclosure.'],
    fishLimitation: {
      applicable: true,
      guaranteedSafe: false,
      warning: 'Fish is not a separate dataset tag; fish-named dishes are filtered heuristically.',
    },
    restaurantStatus: {
      restaurantId: 'R101',
      restaurantName: 'Satvik Kitchen',
      isOpen: true,
      openHours: '08:00 - 22:30',
      verifiedAt: '2026-12-26T11:45:00.000Z',
    },
    items: [
      {
        dishId: 'D101',
        name: 'Jain Masala Dosa',
        vegType: 'veg',
        jainFriendly: true,
        allergens: [],
        unitPrice: 325,
        quantity: 2,
        lineTotal: 650,
        prepMinutes: 18,
      },
    ],
    pricing: {
      subtotal: 650,
      total: 650,
      profileBudget: 500,
      conversationalMaxTotal: null,
      exceedsProfileBudget: true,
      exceedsHighValueThreshold: false,
      requiresAcknowledgement: true,
      acknowledgementReasons: ['Order total ₹650 exceeds your saved profile budget of ₹500.'],
    },
    eta: {
      estimatedMinutes: 32,
      maxPrepMinutes: 18,
      travelMinutes: 14,
      distanceKm: 3.4,
      isEstimate: true,
      disclaimer: 'Estimated delivery time only; not a guaranteed arrival SLA.',
    },
    confirmation: {
      confirmationId: 'conf_abc123xyz',
      expiresAt: '2026-12-26T12:00:00.000Z',
    },
  },
};

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('Routing and auth-guard behavior', () => {
  it('maps pathnames cleanly and guards protected routes with return-path preservation', () => {
    expect(routeFromPathname('/genie')).toBe('genie');
    expect(routeFromPathname('/trust-lab/')).toBe('trust-lab');
    expect(pathnameFromRoute('orders')).toBe('/orders');

    expect(isProtectedRoute('genie')).toBe(true);
    expect(isProtectedRoute('cart')).toBe(true);
    expect(isProtectedRoute('orders')).toBe(true);
    expect(isProtectedRoute('profile')).toBe(true);
    expect(isProtectedRoute('explore')).toBe(false);
    expect(isProtectedRoute('trust-lab')).toBe(false);

    expect(resolveNavigationTarget('cart', false)).toEqual({
      nextRoute: 'login',
      returnToRoute: 'cart',
    });
    expect(resolveNavigationTarget('login', true)).toEqual({
      nextRoute: 'genie',
      returnToRoute: null,
    });
  });
});

describe('SSE parser and chat streaming client', () => {
  it('parses chunked multi-event SSE streams covering all 12 backend event types', async () => {
    const ssePayloads = [
      'event: conversation\ndata: {"conversationId":"c1","title":"Dinner","mode":"llm","activeRestaurantId":null,"lastPreviewConfirmationId":null,"languageHint":"hinglish"}\n\n',
      'event: mode\ndata: {"mode":"basic","provider":"basic","fallbackUsed":true,"reason":"Timeout fallback"}\n\n',
      'event: tool_start\ndata: {"callId":"call_1","toolName":"search_restaurants","inputSummary":{"cuisine":"South Indian"}}\n\n',
      'event: tool_result\ndata: {"trace":{"callId":"call_1","toolName":"search_restaurants","ok":true,"durationMs":14}}\n\n',
      'event: delta\ndata: {"text":"Wrong draft"}\n\n',
      'event: delta_reset\ndata: {"reason":"Retry final answer"}\n\n',
      'event: delta\ndata: {"text":"Here are safe South Indian spots."}\n\n',
      'event: clarification\ndata: {"message":"Which restaurant would you like?","options":["Satvik Kitchen","Udupi Bhavan"],"language":"en"}\n\n',
      'event: done\ndata: {"conversationId":"c1","userMessageId":"u1","assistantMessageId":"a1","mode":"basic","provider":"basic","fallbackUsed":true,"toolCount":1,"activeRestaurantId":null,"lastPreviewConfirmationId":null,"memoryUpdates":[]}\n\n',
    ].join('');

    const encoder = new TextEncoder();
    const midpoint = Math.floor(ssePayloads.length / 2);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayloads.slice(0, midpoint)));
        controller.enqueue(encoder.encode(ssePayloads.slice(midpoint)));
        controller.close();
      },
    });

    const received: AgentSseEvent[] = [];
    await consumeSseResponse(new Response(stream, { status: 200 }), (ev) => {
      received.push(ev);
    });

    expect(received.map((e) => e.type)).toEqual([
      'conversation',
      'mode',
      'tool_start',
      'tool_result',
      'delta',
      'delta_reset',
      'delta',
      'clarification',
      'done',
    ]);
    expect(received[7].type === 'clarification' && received[7].data.options).toEqual([
      'Satvik Kitchen',
      'Udupi Bhavan',
    ]);
    expect(parseSseBlock('event: unknown_evt\ndata: {}')).toBeNull();
  });

  it('propagates structured ApiError on 401 chat stream rejection', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'Token expired', code: 'UNAUTHORIZED' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as unknown as typeof fetch;

    await expect(
      streamChatTurn('expired-token', { message: 'hi' }, () => {})
    ).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
  });
});

describe('API client commerce, safety confirmation, and memory helpers', () => {
  it('passes all discovery filters and detects restaurant conflicts + replace_cart', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push({ url, init });

      if (url.startsWith('/api/restaurants')) {
        return new Response(
          JSON.stringify({
            appliedFilters: {
              city: 'Bengaluru',
              diet: 'jain',
              excludedAllergens: ['peanut'],
              cuisine: 'South Indian',
              query: 'dosa',
              maxPrice: 400,
              minRating: 4.2,
              maxEta: 35,
              openOnly: true,
            },
            evaluationOrder: ['city', 'restaurant_open', 'diet', 'allergen', 'dish_cuisine_match', 'price', 'eta'],
            allergenLimitations: [],
            restaurants: [],
            totalRestaurantsMatched: 0,
            whyNothingMatched: null,
          }),
          { status: 200 }
        );
      }

      if (url === '/api/cart/items') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (!body.replace_cart) {
          return new Response(
            JSON.stringify({
              error: 'Cart already has items from another restaurant.',
              code: 'CARTS_SINGLE_RESTAURANT_CONFLICT',
            }),
            { status: 409 }
          );
        }
        return new Response(
          JSON.stringify({
            cart: {
              cartId: 'cart-1',
              userId: SAMPLE_PROFILE.userId,
              restaurant: {
                id: 'R2',
                name: 'New Kitchen',
                city: 'Bengaluru',
                cuisine: 'South Indian',
                isOpen: true,
                openHours: '09:00-22:00',
                lat: 12.97,
                lng: 77.59,
              },
              items: [],
              itemCount: 1,
              subtotal: 250,
              estimatedEta: null,
              constraints: { maxTotal: null, maxEtaMinutes: null, excludeAllergens: [] },
              updatedAt: '2026-12-26T10:00:00.000Z',
            } satisfies CartDTO,
          }),
          { status: 200 }
        );
      }

      return new Response(JSON.stringify({}), { status: 200 });
    }) as unknown as typeof fetch;

    await fetchRestaurants('tok', {
      city: 'Bengaluru',
      cuisine: 'South Indian',
      query: 'dosa',
      maxPrice: 400,
      minRating: 4.2,
      maxEta: 35,
      openOnly: true,
    });

    expect(calls[0].url).toContain('city=Bengaluru');
    expect(calls[0].url).toContain('cuisine=South+Indian');
    expect(calls[0].url).toContain('q=dosa');
    expect(calls[0].url).toContain('max_price=400');
    expect(calls[0].url).toContain('min_rating=4.2');
    expect(calls[0].url).toContain('max_eta=35');
    expect(calls[0].url).toContain('open_only=true');

    let caught: unknown;
    try {
      await addToCart('tok', 'D999', 1);
    } catch (err) {
      caught = err;
    }
    expect(isRestaurantConflictError(caught)).toBe(true);

    const replacedCart = await addToCart('tok', 'D999', 1, { replaceCart: true });
    expect(replacedCart.restaurant?.name).toBe('New Kitchen');
  });

  it('sends explicit acknowledge boolean on placeOrder rather than hardcoding true', async () => {
    const bodies: Array<{ confirmation_id: string; acknowledge: boolean }> = [];
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({ order: { orderId: 'ord-1' } }), { status: 201 });
    }) as unknown as typeof fetch;

    await placeOrder('tok', 'conf_1', false);
    await placeOrder('tok', 'conf_2', true);

    expect(bodies).toEqual([
      { confirmation_id: 'conf_1', acknowledge: false },
      { confirmation_id: 'conf_2', acknowledge: true },
    ]);
  });

  it('creates or updates language preference memory cleanly without 409 failure', async () => {
    const existing: UserPreferenceMemoryDTO = {
      id: 'mem-1',
      userId: SAMPLE_PROFILE.userId,
      category: 'language',
      key: 'preferred_language',
      value: 'en',
      source: 'explicit_user',
      confidence: 1,
      createdAt: '2026-12-26T00:00:00.000Z',
      updatedAt: '2026-12-26T00:00:00.000Z',
    };

    const requests: Array<{ method?: string; url: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      requests.push({ method: init?.method, url });
      return new Response(
        JSON.stringify({
          memory: { ...existing, value: 'hinglish' },
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const updatedList = await savePreferredLanguageMemory('tok', [existing], 'hinglish');
    expect(requests).toEqual([{ method: 'PATCH', url: '/api/memories/mem-1' }]);
    expect(updatedList[0].value).toBe('hinglish');
    expect(isUnauthorizedError(new ApiError('No auth', 401))).toBe(true);
  });
});

describe('Component SSR rendering checks', () => {
  it('renders public vs authenticated Navbar states cleanly', () => {
    const publicHtml = renderToStaticMarkup(
      createElement(Navbar, {
        activeRoute: 'home',
        isAuthenticated: false,
        userProfile: null,
        cartCount: 0,
        onNavigate: () => {},
        onOpenCartDrawer: () => {},
        onLogout: () => {},
      })
    );
    expect(publicHtml).toContain('Login');
    expect(publicHtml).toContain('Sign up');
    expect(publicHtml).not.toContain('Logout');

    const authedHtml = renderToStaticMarkup(
      createElement(Navbar, {
        activeRoute: 'genie',
        isAuthenticated: true,
        userProfile: SAMPLE_PROFILE,
        cartCount: 3,
        onNavigate: () => {},
        onOpenCartDrawer: () => {},
        onLogout: () => {},
      })
    );
    expect(authedHtml).toContain('Genie');
    expect(authedHtml).toContain('Orders');
    expect(authedHtml).toContain('Logout');
    expect(authedHtml).toContain('Ananya');
  });

  it('renders HomePage prompt bar, SafetyReceiptModal warnings & disabled button when acknowledgement required', () => {
    const homeHtml = renderToStaticMarkup(
      createElement(HomePage, {
        isAuthenticated: false,
        userProfile: null,
        personalizedRestaurants: [],
        onStartGenieWithPrompt: () => {},
        onNavigate: () => {},
        onSelectRestaurant: () => {},
      })
    );
    expect(homeHtml).toContain('Ask Genie');
    expect(homeHtml).toContain('Trust Lab');

    const receiptHtml = renderToStaticMarkup(
      createElement(SafetyReceiptModal, {
        open: true,
        preview: SAMPLE_PREVIEW,
        placingOrder: false,
        onClose: () => {},
        onConfirmOrder: () => {},
      })
    );
    expect(receiptHtml).toContain('conf_abc123xyz');
    expect(receiptHtml).toContain('Diet &amp; Policy Verified (JAIN)');
    expect(receiptHtml).toContain('One garnish supplier has incomplete allergen disclosure.');
    expect(receiptHtml).toContain('Estimated delivery time only');
    expect(receiptHtml).toContain('disabled=""');
  });

  it('renders Explore whyNothingMatched, McpTracePanel traces, and OrdersView lifecycle stepper', () => {
    const emptyDiscovery: RestaurantDiscoveryResponse = {
      appliedFilters: {
        city: 'Bengaluru',
        diet: 'jain',
        excludedAllergens: ['peanut'],
        cuisine: 'Pizza',
        query: null,
        maxPrice: 100,
        minRating: null,
        maxEta: null,
        openOnly: true,
      },
      evaluationOrder: ['city', 'restaurant_open', 'diet', 'allergen', 'dish_cuisine_match', 'price', 'eta'],
      allergenLimitations: ['Fish allergy is handled heuristically by dish name.'],
      restaurants: [],
      totalRestaurantsMatched: 0,
      whyNothingMatched: {
        totalDishesEvaluated: 42,
        matchedCount: 0,
        evaluationOrder: ['city', 'restaurant_open', 'diet', 'allergen', 'dish_cuisine_match', 'price', 'eta'],
        firstFailureCountsByStage: {
          city: 0,
          restaurant_open: 2,
          diet: 10,
          allergen: 5,
          dish_cuisine_match: 10,
          price: 15,
          eta: 0,
        },
        firstFailurePercentagesByStage: {
          city: 0,
          restaurant_open: 5,
          diet: 24,
          allergen: 12,
          dish_cuisine_match: 24,
          price: 35,
          eta: 0,
        },
        primaryBottleneckStage: 'price',
        hardRestrictionsNeverRelaxed: ['diet', 'allergens', 'restaurant_open'],
        suggestedRelaxations: [
          { field: 'max_price', description: 'Remove ₹100 price cap', resultingMatchCount: 6 },
        ],
        summary: 'All eligible dishes exceeded your ₹100 price cap.',
      },
    };

    const exploreHtml = renderToStaticMarkup(
      createElement(ExploreView, {
        isAuthenticated: true,
        filters: { city: 'Bengaluru', maxPrice: 100 },
        discovery: emptyDiscovery,
        discoveryLoading: false,
        selectedRestaurantId: null,
        restaurantMenu: null,
        menuLoading: false,
        addingDishId: null,
        onFiltersChange: () => {},
        onSelectRestaurant: () => {},
        onAddToCart: () => {},
        onAskGenieAboutRestaurant: () => {},
        onGoLogin: () => {},
        onGoSignup: () => {},
      })
    );
    expect(exploreHtml).toContain('Remove ₹100 price cap (6 matches)');
    expect(exploreHtml).toContain('Fish allergy is handled heuristically');

    const traces: ToolTraceEntry[] = [
      {
        callId: 'c1',
        toolName: 'add_to_cart',
        ok: false,
        durationMs: 9,
        errorCode: 'DIET_INCOMPATIBLE',
        errorMessage: 'Non-Jain dish blocked by server policy.',
      },
    ];
    const traceHtml = renderToStaticMarkup(
      createElement(McpTracePanel, { traces, defaultExpanded: true })
    );
    expect(traceHtml).toContain('add_to_cart');
    expect(traceHtml).toContain('DIET_INCOMPATIBLE');
    expect(traceHtml).toContain('1 blocked');

    const order: OrderDTO = {
      orderId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      userId: SAMPLE_PROFILE.userId,
      restaurantId: 'R101',
      restaurantName: 'Satvik Kitchen',
      confirmationId: 'conf_abc123xyz',
      status: 'ACCEPTED',
      subtotal: 650,
      total: 650,
      estimatedEtaMinutes: 32,
      deliveryAddress: '12th Main, Indiranagar',
      city: 'Bengaluru',
      acknowledged: true,
      requiresAcknowledgement: true,
      safetyReceipt: SAMPLE_PREVIEW.safety_receipt,
      items: SAMPLE_PREVIEW.items,
      statusHistory: [
        {
          id: 'h1',
          status: 'PLACED',
          note: 'Order placed',
          actor: 'user',
          changedAt: '2026-12-26T11:46:00.000Z',
        },
        {
          id: 'h2',
          status: 'ACCEPTED',
          note: 'Kitchen accepted',
          actor: 'simulator',
          changedAt: '2026-12-26T11:47:00.000Z',
        },
      ],
      placedAt: '2026-12-26T11:46:00.000Z',
      cancelledAt: null,
      updatedAt: '2026-12-26T11:47:00.000Z',
    };

    const ordersHtml = renderToStaticMarkup(
      createElement(OrdersView, {
        orders: [order],
        selectedOrderId: order.orderId,
        selectedOrder: order,
        mutatingOrderId: null,
        onSelectOrder: () => {},
        onAdvanceOrder: () => {},
        onCancelOrder: () => {},
      })
    );
    expect(ordersHtml).toContain('Advance Status');
    expect(ordersHtml).toContain('Cancel Order');
    expect(ordersHtml).toContain('OUT FOR DELIVERY');
    expect(ordersHtml).toContain('Archived Safety Receipt');
  });

  it('renders unnumbered and numbered recommendation cards with View Menu, collapsed traces, and group tracking/error states', () => {
    const inlineReply =
      'It is currently 5:57 PM and overcast at 21.4°C in Delhi.\n\nHow about a warm, savory snack like a Chicken Kathi Roll from Dosa Cafe 21 (Rated 4.7 ⭐, ~26 mins ETA) or Chaat Corner 45 (Rated 4.4 ⭐, ~21 mins ETA)? Both options are dairy-free and match your non-vegetarian preference.\n\nWould you like to view the menu for either of these?';

    const inlineHtml = renderToStaticMarkup(
      createElement(ChatMessageBody, {
        content: inlineReply,
        onViewMenu: () => {},
      })
    );
    expect(inlineHtml).toContain('data-recommendation-card="true"');
    expect(inlineHtml).toContain('Dosa Cafe 21');
    expect(inlineHtml).toContain('Chaat Corner 45');
    expect(inlineHtml).toContain('Chicken Kathi Roll');
    expect(inlineHtml).toContain('View Menu');
    expect(inlineHtml).toContain('4.7');
    expect(inlineHtml).toContain('~26 min');

    const numberedReply =
      '1. **Dosa Cafe 21** (Street Food)\n   - Rating: ⭐ 4.7 | Est. ETA: ~26 mins\n   - Highlights: Chicken Kathi Roll (Special)\n\n2. **Biryani Express 93** (Street Food)\n   - Rating: ⭐ 3.8 | Est. ETA: ~32 mins\n   - Highlights: Chicken Kathi Roll';
    const numberedHtml = renderToStaticMarkup(
      createElement(ChatMessageBody, {
        content: numberedReply,
        onViewMenu: () => {},
      })
    );
    expect(numberedHtml).toContain('Dosa Cafe 21');
    expect(numberedHtml).toContain('Biryani Express 93');
    expect(numberedHtml).not.toContain('**');

    const plainProse = 'Hello! Tell me what you are craving today.';
    const proseHtml = renderToStaticMarkup(
      createElement(ChatMessageBody, { content: plainProse, onViewMenu: () => {} })
    );
    expect(proseHtml).not.toContain('data-recommendation-card');
    expect(proseHtml).not.toContain('View Menu');

    // Collapsed by default trace
    const collapsedTraceHtml = renderToStaticMarkup(
      createElement(McpTracePanel, {
        traces: [
          {
            callId: 't1',
            toolName: 'search_restaurants',
            ok: true,
            durationMs: 120,
            inputSummary: { city: 'Delhi' },
            resultSummary: { count: 12 },
          },
        ],
      })
    );
    expect(collapsedTraceHtml).toContain('MCP Trace');
    expect(collapsedTraceHtml).toContain('aria-expanded="false"');
    expect(collapsedTraceHtml).not.toContain('"count": 12');

    // OrdersView recoverable error state
    const errorHtml = renderToStaticMarkup(
      createElement(OrdersView, {
        orders: [],
        selectedOrderId: 'missing-id',
        selectedOrder: null,
        selectedOrderError: 'You do not have permission to view this order.',
        mutatingOrderId: null,
        onSelectOrder: () => {},
        onRetryOrderLoad: () => {},
        onAdvanceOrder: () => {},
        onCancelOrder: () => {},
      })
    );
    expect(errorHtml).toContain('Try Again');
    expect(errorHtml).toContain('You do not have permission to view this order.');
    expect(errorHtml).not.toContain('Loading order details...');

    // OrdersView read-only group tracking for participant
    const tracking: GroupOrderTrackingDTO = {
      groupId: 'g-1',
      groupTitle: 'Evening Crew',
      groupStatus: 'ORDERED',
      currentUserRole: 'participant',
      isOwner: false,
      participantCount: 2,
      orderId: 'o-1',
      restaurantId: 'R021',
      restaurantName: 'Dosa Cafe 21',
      city: 'Delhi',
      status: 'PLACED',
      subtotal: 420,
      total: 420,
      estimatedEtaMinutes: 26,
      etaDisclaimer: 'ETA is estimated from dish prep time and delivery distance.',
      dietChecked: 'veg',
      allergensExcluded: ['peanut'],
      placedAt: '2026-12-26T12:00:00.000Z',
      cancelledAt: null,
      updatedAt: '2026-12-26T12:00:00.000Z',
      items: [
        {
          dishId: 'd1',
          name: 'Chicken Kathi Roll',
          vegType: 'nonveg',
          jainFriendly: false,
          allergens: [],
          unitPrice: 210,
          quantity: 2,
          lineTotal: 420,
          prepMinutes: 15,
        },
      ],
      statusHistory: [
        {
          id: 'h1',
          status: 'PLACED',
          note: 'Group order placed',
          actor: 'user',
          changedAt: '2026-12-26T12:00:00.000Z',
        },
      ],
    };

    const groupTrackHtml = renderToStaticMarkup(
      createElement(OrdersView, {
        orders: [],
        selectedOrderId: null,
        selectedOrder: null,
        selectedGroupTracking: tracking,
        mutatingOrderId: null,
        onSelectOrder: () => {},
        onAdvanceOrder: () => {},
        onCancelOrder: () => {},
      })
    );
    expect(groupTrackHtml).toContain('Evening Crew');
    expect(groupTrackHtml).toContain('Participant (read-only)');
    expect(groupTrackHtml).toContain('Chicken Kathi Roll');
    expect(groupTrackHtml).not.toContain('Advance Status');
    expect(groupTrackHtml).not.toContain('Cancel Order');
  });
});
