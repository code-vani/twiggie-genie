import type { SupportedDiet } from './auth.ts';
import type { SafetyReceipt } from './commerce.ts';

export type GroupOrderStatus = 'OPEN' | 'PREVIEWED' | 'ORDERED' | 'CLOSED' | 'EXPIRED';
export type GroupMemberRole = 'owner' | 'participant';

export interface GroupMemberDTO {
  userId: string;
  name: string;
  role: GroupMemberRole;
  diet: SupportedDiet;
  allergens: string[];
  city: string;
  defaultBudget: number | null;
  joinedAt: string;
}

export interface GroupCartItemViolationDTO {
  code: string;
  stage: string;
  message: string;
}

export interface GroupCartItemDTO {
  id: string;
  dishId: string;
  dishName: string;
  restaurantId: string;
  vegType: 'veg' | 'egg' | 'nonveg';
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  unitPrice: number;
  quantity: number;
  lineTotal: number;
  prepMinutes: number;
  addedByUserId: string;
  addedByName: string;
  updatedAt: string;
  eligible: boolean;
  violations: GroupCartItemViolationDTO[];
}

export interface GroupSafetySummaryDTO {
  strictestDiet: SupportedDiet;
  unionAllergens: string[];
  unionRawAllergens: string[];
  hasUnknownAllergens: boolean;
  unknownAllergens: string[];
  fishAllergyDeclared: boolean;
  dietaryConflicts: string[];
  cityMismatch: boolean;
  participantCities: string[];
  minimumMemberBudget: number | null;
  ownerBudget: number | null;
  totalAmount: number;
  exceedsOwnerBudget: boolean;
  exceedsHighValueThreshold: boolean;
  exceedsMinimumMemberBudget: boolean;
  requiresAcknowledgement: boolean;
  acknowledgementReasons: string[];
  hasUnsafeItems: boolean;
  unsafeItemMessages: string[];
  suspiciousRestaurantContent: boolean;
  restaurantOpen: boolean;
  restaurantOpenHours: string;
  estimatedEtaMinutes: number | null;
  requiresClarification: boolean;
  limitations: string[];
}

export interface GroupOrderSessionDTO {
  id: string;
  joinCode: string;
  title: string;
  status: GroupOrderStatus;
  ownerUserId: string;
  ownerName: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    openHours: string;
    isOpen: boolean;
    hasSuspiciousContent: boolean;
  };
  currentUserRole: GroupMemberRole;
  orderId: string | null;
  memberCount: number;
  itemCount: number;
  subtotal: number;
  members: GroupMemberDTO[];
  items: GroupCartItemDTO[];
  safetySummary: GroupSafetySummaryDTO;
  expiresAt: string;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GroupOrderSummaryDTO {
  id: string;
  joinCode: string;
  title: string;
  status: GroupOrderStatus;
  ownerUserId: string;
  ownerName: string;
  currentUserRole: GroupMemberRole;
  restaurantId: string;
  restaurantName: string;
  restaurantCity: string;
  restaurantIsOpen: boolean;
  memberCount: number;
  itemCount: number;
  subtotal: number;
  orderId: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface GroupOrderPreviewResponse {
  groupId: string;
  confirmation_id: string;
  expires_at: string;
  requires_acknowledgement: boolean;
  acknowledgement_reasons: string[];
  safety_receipt: SafetyReceipt;
  safety_summary: GroupSafetySummaryDTO;
  group: GroupOrderSessionDTO;
}

export interface CreateGroupOrderPayload {
  restaurantId?: string;
  restaurant_id?: string;
  title?: string;
  expiresInMinutes?: number;
}

export interface JoinGroupOrderPayload {
  joinCode?: string;
  join_code?: string;
}

export interface AddGroupCartItemPayload {
  dishId?: string;
  dish_id?: string;
  quantity: number;
}

export interface UpdateGroupCartItemPayload {
  quantity: number;
}

export interface PlaceGroupOrderPayload {
  confirmation_id?: string;
  confirmationId?: string;
  acknowledge?: boolean;
}

export interface GroupOrderTrackingItemDTO {
  dishId: string;
  name: string;
  vegType: 'veg' | 'egg' | 'nonveg';
  jainFriendly: boolean;
  allergens: string[];
  unitPrice: number;
  quantity: number;
  lineTotal: number;
  prepMinutes: number;
}

export interface GroupOrderTrackingStatusEntryDTO {
  id: string;
  status: string;
  note: string;
  actor: string;
  changedAt: string;
}

/**
 * Scoped tracking projection shared strictly with active members of a group session.
 * Deliberately excludes private owner profile details (deliveryAddress, email, confirmationId).
 */
export interface GroupOrderTrackingDTO {
  groupId: string;
  groupTitle: string;
  groupStatus: GroupOrderStatus;
  currentUserRole: GroupMemberRole;
  isOwner: boolean;
  participantCount: number;
  orderId: string;
  restaurantId: string;
  restaurantName: string;
  city: string;
  status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  subtotal: number;
  total: number;
  estimatedEtaMinutes: number;
  etaDisclaimer: string;
  dietChecked: string;
  allergensExcluded: string[];
  items: GroupOrderTrackingItemDTO[];
  statusHistory: GroupOrderTrackingStatusEntryDTO[];
  placedAt: string;
  cancelledAt: string | null;
  updatedAt: string;
}

