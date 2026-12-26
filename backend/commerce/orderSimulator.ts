import crypto from 'node:crypto';
import type { OrderLifecycleStatus } from '../../shared/types/commerce.ts';
import { CommerceConflictError } from './errors.ts';

export const ORDER_ACTIVE_LIFECYCLE: readonly OrderLifecycleStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;

export const CANCELLABLE_ORDER_STATUSES: ReadonlySet<OrderLifecycleStatus> = new Set([
  'PLACED',
  'ACCEPTED',
]);

export function getNextOrderLifecycleStatus(
  current: OrderLifecycleStatus
): OrderLifecycleStatus {
  const index = ORDER_ACTIVE_LIFECYCLE.indexOf(current);
  if (current === 'CANCELLED') {
    throw new CommerceConflictError(
      'Cannot advance a cancelled order.',
      'ORDER_ALREADY_CANCELLED'
    );
  }
  if (current === 'DELIVERED' || index === -1 || index === ORDER_ACTIVE_LIFECYCLE.length - 1) {
    throw new CommerceConflictError(
      `Order is already in terminal status "${current}".`,
      'ORDER_ALREADY_TERMINAL'
    );
  }
  return ORDER_ACTIVE_LIFECYCLE[index + 1];
}

export function canCancelOrderStatus(current: OrderLifecycleStatus): boolean {
  return CANCELLABLE_ORDER_STATUSES.has(current);
}

export interface SnapshotHashPayload {
  userId: string;
  restaurantId: string;
  restaurantName: string;
  restaurantCity: string;
  restaurantLat: number;
  restaurantLng: number;
  restaurantOpenHours: string;
  items: Array<{
    dishId: string;
    name: string;
    vegType: string;
    jainFriendly: boolean;
    allergens: string[];
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    prepMinutes: number;
  }>;
  subtotalAmount: number;
  totalAmount: number;
  estimatedEtaMinutes: number;
  maxPrepMinutes: number;
  etaDistanceKm: number;
  deliveryAddress: string;
  city: string;
  userLat: number;
  userLng: number;
  diet: string;
  profileDefaultBudget: number | null;
  profileAllergens: string[];
  canonicalAllergens: string[];
  conversationalExcludeAllergens: string[];
  conversationalMaxTotal: number | null;
  conversationalMaxEta: number | null;
  requiresAcknowledgement: boolean;
}

export function computeCartSnapshotHash(payload: SnapshotHashPayload): string {
  const canonical = {
    userId: payload.userId,
    restaurantId: payload.restaurantId,
    restaurantName: payload.restaurantName,
    restaurantCity: payload.restaurantCity,
    restaurantLat: payload.restaurantLat,
    restaurantLng: payload.restaurantLng,
    restaurantOpenHours: payload.restaurantOpenHours,
    items: [...payload.items]
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((item) => ({
        dishId: item.dishId,
        name: item.name,
        vegType: item.vegType,
        jainFriendly: item.jainFriendly,
        allergens: [...item.allergens].sort(),
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        lineTotal: item.lineTotal,
        prepMinutes: item.prepMinutes,
      })),
    subtotalAmount: payload.subtotalAmount,
    totalAmount: payload.totalAmount,
    estimatedEtaMinutes: payload.estimatedEtaMinutes,
    maxPrepMinutes: payload.maxPrepMinutes,
    etaDistanceKm: payload.etaDistanceKm,
    deliveryAddress: payload.deliveryAddress,
    city: payload.city,
    userLat: payload.userLat,
    userLng: payload.userLng,
    diet: payload.diet,
    profileDefaultBudget: payload.profileDefaultBudget,
    profileAllergens: [...payload.profileAllergens].sort(),
    canonicalAllergens: [...payload.canonicalAllergens].sort(),
    conversationalExcludeAllergens: [...payload.conversationalExcludeAllergens].sort(),
    conversationalMaxTotal: payload.conversationalMaxTotal,
    conversationalMaxEta: payload.conversationalMaxEta,
    requiresAcknowledgement: payload.requiresAcknowledgement,
  };

  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function generateConfirmationId(): string {
  return `conf_${crypto.randomBytes(24).toString('base64url')}`;
}
