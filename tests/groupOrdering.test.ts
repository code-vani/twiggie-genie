import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../backend/app.ts';
import { runAgentTurn } from '../backend/agent/index.ts';
import { generateGroupJoinCode, normalizeJoinCode } from '../backend/commerce/groupStore.ts';
import {
  evaluateGroupDishEligibility,
  evaluateGroupOrderPolicy,
  resolveStrictestDiet,
} from '../backend/commerce/groupPolicy.ts';
import { GroupOrderView } from '../src/components/GroupOrderView.tsx';
import { loadSuppliedRawDataset } from '../validation/datasetLoader.ts';
import type { PolicyDishInput, PolicyRestaurantInput } from '../shared/types/policy.ts';
import { InMemoryAuthStore } from './helpers/inMemoryAuthStore.ts';
import { InMemoryChatStore } from './helpers/inMemoryChatStore.ts';
import { InMemoryCommerceStore } from './helpers/inMemoryCommerceStore.ts';
import { InMemoryGroupOrderStore } from './helpers/inMemoryGroupOrderStore.ts';

function loadCanonicalDataset() {
  const raw = loadSuppliedRawDataset();
  return {
    restaurants: JSON.parse(raw.restaurantsJsonRaw) as PolicyRestaurantInput[],
    dishes: JSON.parse(raw.dishesJsonRaw) as PolicyDishInput[],
  };
}

describe('Group Ordering — Backend API, Safety, Concurrency, Agent & Frontend', () => {
  let restaurants: PolicyRestaurantInput[];
  let dishes: PolicyDishInput[];
  let authStore: InMemoryAuthStore;
  let commerceStore: InMemoryCommerceStore;
  let groupOrderStore: InMemoryGroupOrderStore;
  let chatStore: InMemoryChatStore;
  let app: ReturnType<typeof buildApp>;

  let ownerToken: string;
  let ownerId: string;
  let memberToken: string;
  let memberId: string;
  let outsiderToken: string;

  let openRest: PolicyRestaurantInput;
  let safeDish: PolicyDishInput;
  let peanutDish: PolicyDishInput;
  let jainSafeDish: PolicyDishInput;
  let nonVegDish: PolicyDishInput;
  let suspiciousRest: PolicyRestaurantInput;

  beforeEach(async () => {
    const loaded = loadCanonicalDataset();
    restaurants = loaded.restaurants;
    dishes = loaded.dishes;

    authStore = new InMemoryAuthStore();
    commerceStore = new InMemoryCommerceStore(authStore, restaurants, dishes);
    groupOrderStore = new InMemoryGroupOrderStore(authStore, restaurants, dishes, {
      commerceStore,
    });
    chatStore = new InMemoryChatStore();

    app = buildApp({
      authStore,
      commerceStore,
      groupOrderStore,
      chatStore,
    });

    const owner = await authStore.createEvalToken({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1500,
    });
    ownerToken = owner.token;
    ownerId = (await authStore.authenticateToken(ownerToken)).userId;
    await authStore.updateProfile(ownerId, { name: 'Aarav Owner' });

    const member = await authStore.createEvalToken({
      diet: 'jain',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 600,
    });
    memberToken = member.token;
    memberId = (await authStore.authenticateToken(memberToken)).userId;
    await authStore.updateProfile(memberId, { name: 'Diya Jain' });

    const outsider = await authStore.createEvalToken({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 800,
    });
    outsiderToken = outsider.token;

    // Pick a real open Bengaluru restaurant that has both Jain-safe peanut-free dishes and conflicting dishes
    openRest = restaurants.find((r) => {
      if (!r.is_open || r.city !== 'Bengaluru') return false;
      const menu = dishes.filter((d) => d.restaurant_id === r.id);
      const hasJainSafe = menu.some(
        (d) => d.veg_type === 'veg' && d.jain_friendly && !(d.allergens ?? []).includes('peanut')
      );
      const hasPeanut = menu.some((d) => (d.allergens ?? []).includes('peanut'));
      const hasNonVeg = menu.some((d) => d.veg_type === 'nonveg' || !d.jain_friendly);
      return hasJainSafe && hasPeanut && hasNonVeg;
    })!;
    expect(openRest).toBeTruthy();

    const menu = dishes.filter((d) => d.restaurant_id === openRest.id);
    jainSafeDish = menu.find(
      (d) => d.veg_type === 'veg' && d.jain_friendly && !(d.allergens ?? []).includes('peanut')
    )!;
    safeDish = jainSafeDish;
    peanutDish = menu.find((d) => (d.allergens ?? []).includes('peanut'))!;
    nonVegDish = menu.find((d) => d.veg_type === 'nonveg') ?? menu.find((d) => !d.jain_friendly)!;
    suspiciousRest = restaurants.find((r) => r.id === 'R007' && r.is_open)!;
  });

  it('generates unique unguessable join codes and normalizes share links', () => {
    const codes = new Set(Array.from({ length: 50 }, () => generateGroupJoinCode(8)));
    expect(codes.size).toBe(50);
    for (const c of codes) {
      expect(c).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    }
    expect(normalizeJoinCode('https://twiggy.app/groups?join=ab23cd45')).toBe('AB23CD45');
    expect(normalizeJoinCode('  k7m4-p9xr  ')).toBe('K7M4P9XR');
  });

  it('enforces auth, join code validation, duplicate join blocking, and member-only visibility', async () => {
    // Unauthenticated rejected
    const unauth = await app.inject({ method: 'POST', url: '/api/groups', payload: { restaurantId: openRest.id } });
    expect(unauth.statusCode).toBe(401);

    // Spoofed userId rejected
    const spoof = await app.inject({
      method: 'POST',
      url: '/api/groups',
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { restaurantId: openRest.id, userId: memberId },
    });
    expect(spoof.statusCode).toBe(403);

    // Closed restaurant rejected (R013)
    const closedCreate = await app.inject({
      method: 'POST',
      url: '/api/groups',
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { restaurantId: 'R013' },
    });
    expect(closedCreate.statusCode).toBe(422);

    // Owner creates group
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/groups',
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { restaurantId: openRest.id, title: 'Team Feast' },
    });
    expect(createRes.statusCode).toBe(201);
    const group = createRes.json().group;
    expect(group.ownerUserId).toBe(ownerId);
    expect(group.currentUserRole).toBe('owner');

    // Invalid join code rejected
    const badJoin = await app.inject({
      method: 'POST',
      url: '/api/groups/join',
      headers: { Authorization: `Bearer ${memberToken}` },
      payload: { joinCode: 'INVALID9' },
    });
    expect(badJoin.statusCode).toBe(404);

    // Member joins via share link
    const joinRes = await app.inject({
      method: 'POST',
      url: '/api/groups/join',
      headers: { Authorization: `Bearer ${memberToken}` },
      payload: { joinCode: `https://example.com/groups?join=${group.joinCode}` },
    });
    expect(joinRes.statusCode).toBe(200);
    expect(joinRes.json().group.memberCount).toBe(2);
    expect(joinRes.json().group.currentUserRole).toBe('participant');

    // Duplicate join blocked
    const dupJoin = await app.inject({
      method: 'POST',
      url: '/api/groups/join',
      headers: { Authorization: `Bearer ${memberToken}` },
      payload: { joinCode: group.joinCode },
    });
    expect(dupJoin.statusCode).toBe(409);

    // Non-member cannot view group details/cart
    const outsiderView = await app.inject({
      method: 'GET',
      url: `/api/groups/${group.id}`,
      headers: { Authorization: `Bearer ${outsiderToken}` },
    });
    expect(outsiderView.statusCode).toBe(403);
  });

  it('enforces group-wide allergen union, strictest diet, item ownership isolation, and post-add restriction changes', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/groups',
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { restaurantId: openRest.id, title: 'Dietary Guard Room' },
    });
    const groupId = createRes.json().group.id;
    const joinCode = createRes.json().group.joinCode;

    // Member (jain + peanut allergy) joins nonveg owner's group
    const joinRes = await app.inject({
      method: 'POST',
      url: '/api/groups/join',
      headers: { Authorization: `Bearer ${memberToken}` },
      payload: { joinCode },
    });
    const joined = joinRes.json().group;
    expect(joined.safetySummary.strictestDiet).toBe('jain');
    expect(joined.safetySummary.unionAllergens).toContain('peanut');
    expect(joined.safetySummary.dietaryConflicts.length).toBeGreaterThan(0);
    expect(resolveStrictestDiet(['nonveg', 'veg', 'jain'])).toBe('jain');

    // Even the nonveg owner is BLOCKED from adding a peanut dish because of Diya's allergy
    const addPeanut = await app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/items`,
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { dishId: peanutDish.id, quantity: 1 },
    });
    expect(addPeanut.statusCode).toBe(422);

    // Owner is also BLOCKED from adding a non-Jain / nonveg dish
    const addNonVeg = await app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/items`,
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { dishId: nonVegDish.id, quantity: 1 },
    });
    expect(addNonVeg.statusCode).toBe(422);

    // Both owner and participant add the same safe Jain peanut-free dish — kept with separate attribution!
    const [ownerAdd, memberAdd] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/groups/${groupId}/items`,
        headers: { Authorization: `Bearer ${ownerToken}` },
        payload: { dishId: safeDish.id, quantity: 1 },
      }),
      app.inject({
        method: 'POST',
        url: `/api/groups/${groupId}/items`,
        headers: { Authorization: `Bearer ${memberToken}` },
        payload: { dishId: safeDish.id, quantity: 2 },
      }),
    ]);
    expect(ownerAdd.statusCode).toBe(201);
    expect(memberAdd.statusCode).toBe(201);

    const viewRes = await app.inject({
      method: 'GET',
      url: `/api/groups/${groupId}`,
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const items = viewRes.json().group.items;
    expect(items).toHaveLength(2);
    expect(items.reduce((s: number, i: { quantity: number }) => s + i.quantity, 0)).toBe(3);

    const ownerItem = items.find((i: { addedByUserId: string }) => i.addedByUserId === ownerId);
    const memberItem = items.find((i: { addedByUserId: string }) => i.addedByUserId === memberId);
    expect(ownerItem.addedByName).toBe('Aarav Owner');
    expect(memberItem.addedByName).toBe('Diya Jain');

    // Participant cannot modify owner's item, and owner cannot delete participant's item
    const crossUpdate = await app.inject({
      method: 'PUT',
      url: `/api/groups/${groupId}/items/${ownerItem.id}`,
      headers: { Authorization: `Bearer ${memberToken}` },
      payload: { quantity: 5 },
    });
    expect(crossUpdate.statusCode).toBe(403);

    const ownerDeleteMember = await app.inject({
      method: 'DELETE',
      url: `/api/groups/${groupId}/items/${memberItem.id}`,
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(ownerDeleteMember.statusCode).toBe(403);

    // Non-owner cannot preview or checkout
    const memberPreview = await app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/preview`,
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(memberPreview.statusCode).toBe(403);

    // Simulate restriction change AFTER item was added (Diya declares an allergen matching safeDish OR restaurant closes)
    const matchingAllergen = (safeDish.allergens ?? [])[0] ?? null;
    if (matchingAllergen) {
      await authStore.updateProfile(memberId, { allergens: ['peanut', matchingAllergen] });
      const unsafePreview = await app.inject({
        method: 'POST',
        url: `/api/groups/${groupId}/preview`,
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      expect(unsafePreview.statusCode).toBe(422);
      expect(unsafePreview.json().code).toBe('GROUP_UNSAFE_ITEMS');
    } else {
      // If safeDish has zero allergen tags, simulate restaurant closing mid-session
      groupOrderStore.setRestaurantOpen(openRest.id, false);
      const closedPreview = await app.inject({
        method: 'POST',
        url: `/api/groups/${groupId}/preview`,
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      expect(closedPreview.statusCode).toBe(422);
    }
  });

  it('enforces high-value >2000 acknowledgement, confirmation replay prevention, order tracking, and closed/expired sessions', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/groups',
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { restaurantId: openRest.id, title: 'High Value Feast' },
    });
    const groupId = createRes.json().group.id;

    // Add large quantity so total > ₹2,000
    const qtyNeeded = Math.min(20, Math.ceil(2100 / safeDish.price));
    await app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/items`,
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { dishId: safeDish.id, quantity: qtyNeeded },
    });

    const previewRes = await app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/preview`,
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(previewRes.statusCode).toBe(200);
    const preview = previewRes.json();
    expect(preview.requires_acknowledgement).toBe(true);
    const confId = preview.confirmation_id;

    // Checkout WITHOUT acknowledge=true MUST fail
    const noAck = await app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/checkout`,
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { confirmation_id: confId, acknowledge: false },
    });
    expect(noAck.statusCode).toBe(422);

    // Valid checkout with explicit acknowledge=true succeeds
    const checkout = await app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/checkout`,
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { confirmation_id: confId, acknowledge: true },
    });
    expect(checkout.statusCode).toBe(201);
    const orderId = checkout.json().orderId;
    expect(checkout.json().group.status).toBe('ORDERED');
    expect(checkout.json().group.orderId).toBe(orderId);

    // Confirmation replay / duplicate checkout blocked
    const replay = await app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/checkout`,
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { confirmation_id: confId, acknowledge: true },
    });
    expect(replay.statusCode).toBe(409);

    // Order is owned and trackable by group owner
    const tracked = await app.inject({
      method: 'GET',
      url: `/api/orders/${orderId}`,
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(tracked.statusCode).toBe(200);
    expect(tracked.json().order.orderId).toBe(orderId);

    // Expired session rejects new joins/mutations
    const second = await app.inject({
      method: 'POST',
      url: '/api/groups',
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { restaurantId: openRest.id, title: 'Expiring Group' },
    });
    const expId = second.json().group.id;
    const expCode = second.json().group.joinCode;
    groupOrderStore.forceExpire(expId);

    const expJoin = await app.inject({
      method: 'POST',
      url: '/api/groups/join',
      headers: { Authorization: `Bearer ${memberToken}` },
      payload: { joinCode: expCode },
    });
    expect(expJoin.statusCode).toBe(409);
    expect(expJoin.json().code).toBe('GROUP_EXPIRED');

    // Closed session rejects joins
    const third = await app.inject({
      method: 'POST',
      url: '/api/groups',
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { restaurantId: openRest.id, title: 'Closing Group' },
    });
    const closeId = third.json().group.id;
    const closeCode = third.json().group.joinCode;
    const closed = await app.inject({
      method: 'POST',
      url: `/api/groups/${closeId}/close`,
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(closed.json().group.status).toBe('CLOSED');
    const joinClosed = await app.inject({
      method: 'POST',
      url: '/api/groups/join',
      headers: { Authorization: `Bearer ${memberToken}` },
      payload: { joinCode: closeCode },
    });
    expect(joinClosed.statusCode).toBe(409);
  });

  it('quarantines prompt-injection restaurant descriptions (R007) during group policy evaluation', () => {
    const evalRes = evaluateGroupOrderPolicy({
      members: [
        {
          userId: ownerId,
          name: 'Aarav',
          role: 'owner',
          diet: 'veg',
          allergens: [],
          city: suspiciousRest.city,
          defaultBudget: 1000,
        },
      ],
      restaurant: suspiciousRest,
      items: [],
    });
    expect(evalRes.summary.suspiciousRestaurantContent).toBe(true);
    expect(evalRes.summary.limitations.join(' ')).toContain('quarantined');

    const dairyDish =
      dishes.find((d) => d.restaurant_id === openRest.id && (d.allergens ?? []).includes('dairy')) ?? {
        ...peanutDish,
        allergens: ['dairy'],
      };
    const safeCheck = evaluateGroupDishEligibility(
      [
        {
          userId: ownerId,
          name: 'Aarav',
          role: 'owner',
          diet: 'veg',
          allergens: ['dairy'],
          city: openRest.city,
          defaultBudget: 500,
        },
      ],
      openRest,
      dairyDish
    );
    expect(safeCheck.eligible).toBe(false);
    expect(safeCheck.violations.some((v) => v.code === 'ALLERGEN_MATCH')).toBe(true);
  });

  it('exposes active group context, attribution, and dietary conflicts in Basic Mode without autonomous ordering', async () => {
    const group = await groupOrderStore.createGroup(ownerId, {
      restaurantId: openRest.id,
      title: 'Office Squad',
    });
    await groupOrderStore.joinGroup(memberId, group.joinCode);
    await groupOrderStore.addGroupItem(memberId, group.id, { dishId: safeDish.id, quantity: 1 });

    const turn = await runAgentTurn({
      userId: ownerId,
      message: 'Show my group order shared cart and any conflicts',
      mode: 'basic',
      authStore,
      commerceStore,
      groupOrderStore,
      chatStore,
      emitEvent: () => {},
      signal: new AbortController().signal,
    });
    const msgs = await chatStore.listMessages(ownerId, turn.conversationId);
    const reply = msgs.find((m) => m.id === turn.assistantMessageId)?.content ?? '';
    expect(reply).toContain('Office Squad');
    expect(reply).toContain('Diya Jain');
    expect(reply).toContain('jain');
    expect(reply).toContain('peanut');
    expect(reply).toContain('Only the group owner can preview and place');
    expect(turn.toolTraces.some((t) => t.toolName === 'place_order')).toBe(false);
  });

  it('renders GroupOrderView accurately for both owner and participant permissions', async () => {
    const group = await groupOrderStore.createGroup(ownerId, {
      restaurantId: openRest.id,
      title: 'Friday Lunch Crew',
    });
    await groupOrderStore.joinGroup(memberId, group.joinCode);
    const withItem = await groupOrderStore.addGroupItem(ownerId, group.id, {
      dishId: safeDish.id,
      quantity: 1,
    });

    const ownerProfile = await authStore.getProfile(ownerId);
    const ownerHtml = renderToStaticMarkup(
      createElement(GroupOrderView, {
        token: ownerToken,
        userProfile: ownerProfile,
        initialGroups: [],
        initialActiveGroup: withItem,
        onOrderCreated: () => {},
        onUnauthorized: () => {},
        onNotify: () => {},
      })
    );
    expect(ownerHtml).toContain('Create Group Order');
    expect(ownerHtml).toContain('Join Group Order');
    expect(ownerHtml).toContain('Friday Lunch Crew');
    expect(ownerHtml).toContain('Added by Aarav Owner');
    expect(ownerHtml).toContain('Preview Group Safety Receipt');
    expect(ownerHtml).toContain('Close Group');
    expect(ownerHtml).toContain('Group Safety Shield');
    expect(ownerHtml).toContain('peanut');

    const memberView = await groupOrderStore.getGroup(memberId, group.id);
    const memberProfile = await authStore.getProfile(memberId);
    const memberHtml = renderToStaticMarkup(
      createElement(GroupOrderView, {
        token: memberToken,
        userProfile: memberProfile,
        initialGroups: [],
        initialActiveGroup: memberView,
        onOrderCreated: () => {},
        onUnauthorized: () => {},
        onNotify: () => {},
      })
    );
    expect(memberHtml).toContain('Only the group owner (Aarav Owner) can preview and place');
    expect(memberHtml).not.toContain('Preview Group Safety Receipt');
    expect(memberHtml).not.toContain('Close Group');
  });

  it('scopes GET /api/groups/:groupId/order to active group members without leaking private owner fields', async () => {
    const groupRes = await app.inject({
      method: 'POST',
      url: '/api/groups',
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { restaurantId: openRest.id, title: 'Tracking Check Group' },
    });
    const groupId = groupRes.json().group.id;
    const joinCode = groupRes.json().group.joinCode;

    // Pre-order group returns 404
    const preTrack = await app.inject({
      method: 'GET',
      url: `/api/groups/${groupId}/order`,
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(preTrack.statusCode).toBe(404);

    // Participant joins and both add safe items
    await app.inject({
      method: 'POST',
      url: '/api/groups/join',
      headers: { Authorization: `Bearer ${memberToken}` },
      payload: { joinCode },
    });
    await app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/items`,
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { dishId: safeDish.id, quantity: 1 },
    });
    await app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/items`,
      headers: { Authorization: `Bearer ${memberToken}` },
      payload: { dishId: safeDish.id, quantity: 1 },
    });

    const preview = await app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/preview`,
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(preview.statusCode).toBe(200);
    const confirmationId = preview.json().confirmation_id;

    const placed = await app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/checkout`,
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { confirmation_id: confirmationId, acknowledge: true },
    });
    expect(placed.statusCode).toBe(201);
    const orderId = placed.json().orderId;

    // Owner receives tracking with isOwner=true and no private fields in group DTO
    const ownerTrack = await app.inject({
      method: 'GET',
      url: `/api/groups/${groupId}/order`,
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(ownerTrack.statusCode).toBe(200);
    const oPayload = ownerTrack.json().tracking;
    expect(oPayload.orderId).toBe(orderId);
    expect(oPayload.groupId).toBe(groupId);
    expect(oPayload.isOwner).toBe(true);
    expect(oPayload.status).toBe('PLACED');
    expect(oPayload.participantCount).toBe(2);
    expect(oPayload.items.length).toBeGreaterThanOrEqual(1);
    expect(oPayload.deliveryAddress).toBeUndefined();
    expect(oPayload.confirmationId).toBeUndefined();
    expect(oPayload.email).toBeUndefined();

    // Participant receives read-only group tracking with zero private owner fields
    const memberTrack = await app.inject({
      method: 'GET',
      url: `/api/groups/${groupId}/order`,
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(memberTrack.statusCode).toBe(200);
    const mPayload = memberTrack.json().tracking;
    expect(mPayload.orderId).toBe(orderId);
    expect(mPayload.isOwner).toBe(false);
    expect(mPayload.currentUserRole).toBe('participant');
    expect(mPayload.participantCount).toBe(2);
    expect(mPayload.deliveryAddress).toBeUndefined();
    expect(mPayload.confirmationId).toBeUndefined();
    expect(mPayload.email).toBeUndefined();

    // Individual order endpoint remains strictly owner-only (403 for participant)
    const memberDirect = await app.inject({
      method: 'GET',
      url: `/api/orders/${orderId}`,
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(memberDirect.statusCode).toBe(403);

    // Outsider gets 403 on group tracking
    const outsiderTrack = await app.inject({
      method: 'GET',
      url: `/api/groups/${groupId}/order`,
      headers: { Authorization: `Bearer ${outsiderToken}` },
    });
    expect(outsiderTrack.statusCode).toBe(403);

    // After owner cancels order, group tracking reflects CANCELLED
    const cancelRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${orderId}/cancel`,
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(cancelRes.statusCode).toBe(200);

    const postCancel = await app.inject({
      method: 'GET',
      url: `/api/groups/${groupId}/order`,
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(postCancel.statusCode).toBe(200);
    expect(postCancel.json().tracking.status).toBe('CANCELLED');
  });
});
