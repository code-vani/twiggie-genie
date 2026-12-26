import type {
  CartDTO,
  OrderDTO,
  OrderPreviewResponse,
  RestaurantDiscoveryResponse,
  RestaurantMenuResponse,
} from '../../shared/types/commerce.ts';
import type {
  ChatLanguageHint,
  ChatMessageDTO,
  ConversationDTO,
  ConversationMode,
  CreateMemoryInput,
  UpdateConversationInput,
  UpdateMemoryInput,
  UserPreferenceMemoryDTO,
} from '../../shared/types/chat.ts';
import type { TurnContextualInfo } from '../../shared/types/context.ts';
import type {
  AddGroupCartItemPayload,
  CreateGroupOrderPayload,
  GroupOrderPreviewResponse,
  GroupOrderSessionDTO,
  GroupOrderSummaryDTO,
  GroupOrderTrackingDTO,
  PlaceGroupOrderPayload,
} from '../../shared/types/groupOrder.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    code?: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isUnauthorizedError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function isRestaurantConflictError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.code === 'CARTS_SINGLE_RESTAURANT_CONFLICT'
  );
}

export async function parseJsonResponse<T>(response: Response): Promise<T> {
  let payload: (T & { error?: string; code?: string; details?: Record<string, unknown> }) | null =
    null;
  const text = await response.text();
  if (text.trim().length > 0) {
    try {
      payload = JSON.parse(text) as T & {
        error?: string;
        code?: string;
        details?: Record<string, unknown>;
      };
    } catch {
      if (!response.ok) {
        throw new ApiError(
          `Request failed with status ${response.status}`,
          response.status
        );
      }
      throw new ApiError('Server returned malformed JSON.', response.status);
    }
  }

  if (!response.ok) {
    throw new ApiError(
      payload?.error ?? `Request failed with status ${response.status}`,
      response.status,
      payload?.code,
      payload?.details
    );
  }

  return (payload ?? ({} as T)) as T;
}

export async function fetchTurnContext(token: string): Promise<TurnContextualInfo> {
  const response = await fetch('/api/context', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ context: TurnContextualInfo }>(response);
  return data.context;
}

export async function fetchConversations(token: string): Promise<ConversationDTO[]> {
  const response = await fetch('/api/conversations', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ conversations: ConversationDTO[] }>(response);
  return data.conversations;
}

export async function createConversation(
  token: string,
  payload?: { title?: string; activeRestaurantId?: string | null; mode?: ConversationMode }
): Promise<ConversationDTO> {
  const response = await fetch('/api/conversations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload ?? {}),
  });
  const data = await parseJsonResponse<{ conversation: ConversationDTO }>(response);
  return data.conversation;
}

export async function updateConversation(
  token: string,
  conversationId: string,
  payload: UpdateConversationInput
): Promise<ConversationDTO> {
  const response = await fetch(`/api/conversations/${conversationId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{ conversation: ConversationDTO }>(response);
  return data.conversation;
}

export async function deleteConversation(
  token: string,
  conversationId: string
): Promise<void> {
  const response = await fetch(`/api/conversations/${conversationId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok && response.status !== 404) {
    await parseJsonResponse(response);
  }
}

export async function fetchConversationMessages(
  token: string,
  conversationId: string
): Promise<ChatMessageDTO[]> {
  const response = await fetch(`/api/conversations/${conversationId}/messages`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ messages: ChatMessageDTO[] }>(response);
  return data.messages;
}

export async function fetchMemories(token: string): Promise<UserPreferenceMemoryDTO[]> {
  const response = await fetch('/api/memories', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ memories: UserPreferenceMemoryDTO[] }>(response);
  return data.memories;
}

export async function createMemory(
  token: string,
  payload: CreateMemoryInput
): Promise<UserPreferenceMemoryDTO> {
  const response = await fetch('/api/memories', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{ memory: UserPreferenceMemoryDTO }>(response);
  return data.memory;
}

export async function updateMemory(
  token: string,
  memoryId: string,
  payload: UpdateMemoryInput
): Promise<UserPreferenceMemoryDTO> {
  const response = await fetch(`/api/memories/${memoryId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{ memory: UserPreferenceMemoryDTO }>(response);
  return data.memory;
}

export async function deleteMemory(token: string, memoryId: string): Promise<void> {
  const response = await fetch(`/api/memories/${memoryId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok && response.status !== 404) {
    await parseJsonResponse(response);
  }
}

export function extractPreferredLanguage(
  memories: UserPreferenceMemoryDTO[]
): ChatLanguageHint {
  const found = memories.find(
    (m) => m.category === 'language' && (m.value === 'en' || m.value === 'hi' || m.value === 'hinglish')
  );
  return (found?.value as ChatLanguageHint | undefined) ?? 'en';
}

export async function savePreferredLanguageMemory(
  token: string,
  existingMemories: UserPreferenceMemoryDTO[],
  language: ChatLanguageHint
): Promise<UserPreferenceMemoryDTO[]> {
  const existing = existingMemories.find(
    (m) => m.category === 'language' && (m.key === 'preferred_language' || m.key === 'language')
  );

  if (existing) {
    const updated = await updateMemory(token, existing.id, {
      value: language,
      source: 'explicit_user',
      confidence: 1,
    });
    return existingMemories.map((m) => (m.id === updated.id ? updated : m));
  }

  try {
    const created = await createMemory(token, {
      category: 'language',
      key: 'preferred_language',
      value: language,
      source: 'explicit_user',
      confidence: 1,
    });
    return [created, ...existingMemories];
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      const fresh = await fetchMemories(token);
      const match = fresh.find((m) => m.category === 'language');
      if (match) {
        const updated = await updateMemory(token, match.id, {
          value: language,
          source: 'explicit_user',
          confidence: 1,
        });
        return fresh.map((m) => (m.id === updated.id ? updated : m));
      }
      return fresh;
    }
    throw error;
  }
}

export interface RestaurantFilterParams {
  city?: string;
  cuisine?: string;
  query?: string;
  maxPrice?: number | null;
  minRating?: number | null;
  maxEta?: number | null;
  openOnly?: boolean;
}

export async function fetchRestaurants(
  token: string,
  params?: RestaurantFilterParams
): Promise<RestaurantDiscoveryResponse> {
  const query = new URLSearchParams();
  if (params?.city) query.set('city', params.city);
  if (params?.cuisine) query.set('cuisine', params.cuisine);
  if (params?.query) query.set('q', params.query);
  if (params?.maxPrice !== undefined && params?.maxPrice !== null) {
    query.set('max_price', String(params.maxPrice));
  }
  if (params?.minRating !== undefined && params?.minRating !== null) {
    query.set('min_rating', String(params.minRating));
  }
  if (params?.maxEta !== undefined && params?.maxEta !== null) {
    query.set('max_eta', String(params.maxEta));
  }
  if (params?.openOnly !== undefined) {
    query.set('open_only', String(params.openOnly));
  }

  const url = `/api/restaurants${query.toString() ? `?${query.toString()}` : ''}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseJsonResponse<RestaurantDiscoveryResponse>(response);
}

export async function fetchRestaurantMenu(
  token: string,
  restaurantId: string
): Promise<RestaurantMenuResponse> {
  const response = await fetch(`/api/restaurants/${restaurantId}/menu`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseJsonResponse<RestaurantMenuResponse>(response);
}

export async function fetchCart(token: string): Promise<CartDTO> {
  const response = await fetch('/api/cart', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ cart: CartDTO }>(response);
  return data.cart;
}

export async function addToCart(
  token: string,
  dishId: string,
  quantity = 1,
  options?: { mode?: 'add' | 'set'; replaceCart?: boolean }
): Promise<CartDTO> {
  const response = await fetch('/api/cart/items', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      dish_id: dishId,
      quantity,
      mode: options?.mode ?? 'add',
      replace_cart: options?.replaceCart ?? false,
    }),
  });
  const data = await parseJsonResponse<{ cart: CartDTO }>(response);
  return data.cart;
}

export async function updateCartItem(
  token: string,
  dishId: string,
  quantity: number
): Promise<CartDTO> {
  const response = await fetch(`/api/cart/items/${dishId}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ quantity, mode: 'set' }),
  });
  const data = await parseJsonResponse<{ cart: CartDTO }>(response);
  return data.cart;
}

export async function removeCartItem(token: string, dishId: string): Promise<CartDTO> {
  const response = await fetch(`/api/cart/items/${dishId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ cart: CartDTO }>(response);
  return data.cart;
}

export async function clearCart(token: string): Promise<CartDTO> {
  const response = await fetch('/api/cart', {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ cart: CartDTO }>(response);
  return data.cart;
}

export async function previewOrder(token: string): Promise<OrderPreviewResponse> {
  const response = await fetch('/api/orders/preview', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
  return parseJsonResponse<OrderPreviewResponse>(response);
}

export async function placeOrder(
  token: string,
  confirmationId: string,
  acknowledge = false
): Promise<OrderDTO> {
  const response = await fetch('/api/orders/place', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      confirmation_id: confirmationId,
      acknowledge,
    }),
  });
  const data = await parseJsonResponse<{ order: OrderDTO }>(response);
  return data.order;
}

export async function fetchOrders(token: string): Promise<OrderDTO[]> {
  const response = await fetch('/api/orders', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ orders: OrderDTO[] }>(response);
  return data.orders;
}

export async function fetchOrder(token: string, orderId: string): Promise<OrderDTO> {
  const response = await fetch(`/api/orders/${orderId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ order: OrderDTO }>(response);
  return data.order;
}

export async function cancelOrder(
  token: string,
  orderId: string,
  note = 'Cancelled by customer'
): Promise<OrderDTO> {
  const response = await fetch(`/api/orders/${orderId}/cancel`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ note }),
  });
  const data = await parseJsonResponse<{ order: OrderDTO }>(response);
  return data.order;
}

export async function advanceOrder(
  token: string,
  orderId: string,
  note = 'Status progressed in simulator'
): Promise<OrderDTO> {
  const response = await fetch(`/api/orders/${orderId}/advance`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ note }),
  });
  const data = await parseJsonResponse<{ order: OrderDTO }>(response);
  return data.order;
}

export async function fetchGroups(token: string): Promise<GroupOrderSummaryDTO[]> {
  const response = await fetch('/api/groups', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ groups: GroupOrderSummaryDTO[] }>(response);
  return data.groups;
}

export async function createGroupOrder(
  token: string,
  payload: CreateGroupOrderPayload
): Promise<GroupOrderSessionDTO> {
  const response = await fetch('/api/groups', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{ group: GroupOrderSessionDTO }>(response);
  return data.group;
}

export async function joinGroupOrder(
  token: string,
  joinCode: string
): Promise<GroupOrderSessionDTO> {
  const response = await fetch('/api/groups/join', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ joinCode }),
  });
  const data = await parseJsonResponse<{ group: GroupOrderSessionDTO }>(response);
  return data.group;
}

export async function fetchGroupOrder(
  token: string,
  groupId: string
): Promise<GroupOrderSessionDTO> {
  const response = await fetch(`/api/groups/${encodeURIComponent(groupId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ group: GroupOrderSessionDTO }>(response);
  return data.group;
}

export async function addGroupOrderItem(
  token: string,
  groupId: string,
  payload: AddGroupCartItemPayload
): Promise<GroupOrderSessionDTO> {
  const response = await fetch(`/api/groups/${encodeURIComponent(groupId)}/items`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{ group: GroupOrderSessionDTO }>(response);
  return data.group;
}

export async function updateGroupOrderItem(
  token: string,
  groupId: string,
  itemId: string,
  quantity: number
): Promise<GroupOrderSessionDTO> {
  const response = await fetch(
    `/api/groups/${encodeURIComponent(groupId)}/items/${encodeURIComponent(itemId)}`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ quantity }),
    }
  );
  const data = await parseJsonResponse<{ group: GroupOrderSessionDTO }>(response);
  return data.group;
}

export async function removeGroupOrderItem(
  token: string,
  groupId: string,
  itemId: string
): Promise<GroupOrderSessionDTO> {
  const response = await fetch(
    `/api/groups/${encodeURIComponent(groupId)}/items/${encodeURIComponent(itemId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  const data = await parseJsonResponse<{ group: GroupOrderSessionDTO }>(response);
  return data.group;
}

export async function previewGroupOrder(
  token: string,
  groupId: string
): Promise<GroupOrderPreviewResponse> {
  const response = await fetch(`/api/groups/${encodeURIComponent(groupId)}/preview`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseJsonResponse<GroupOrderPreviewResponse>(response);
}

export async function placeGroupOrder(
  token: string,
  groupId: string,
  payload: PlaceGroupOrderPayload
): Promise<{ group: GroupOrderSessionDTO; orderId: string; status: string }> {
  const response = await fetch(`/api/groups/${encodeURIComponent(groupId)}/checkout`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<{ group: GroupOrderSessionDTO; orderId: string; status: string }>(
    response
  );
}

export async function fetchGroupOrderTracking(
  token: string,
  groupId: string
): Promise<GroupOrderTrackingDTO> {
  const response = await fetch(`/api/groups/${encodeURIComponent(groupId)}/order`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ tracking: GroupOrderTrackingDTO }>(response);
  return data.tracking;
}

export async function closeGroupOrder(
  token: string,
  groupId: string
): Promise<GroupOrderSessionDTO> {
  const response = await fetch(`/api/groups/${encodeURIComponent(groupId)}/close`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonResponse<{ group: GroupOrderSessionDTO }>(response);
  return data.group;
}
