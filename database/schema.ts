import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

/**
 * Drizzle ORM schema for Twiggy Genie on Neon PostgreSQL.
 *
 * Phase 1B tables:
 * - restaurants (R001..R120)
 * - dishes (D0001..D3000)
 *
 * Phase 2A tables:
 * - users
 * - auth_credentials
 * - auth_sessions
 * - user_profiles
 *
 * Phase 2C tables:
 * - carts
 * - cart_items
 * - order_preview_confirmations
 * - orders
 * - order_items
 * - order_status_history
 *
 * Phase 4A tables:
 * - conversations
 * - chat_messages
 * - user_preference_memories
 */

export const restaurants = pgTable(
  'restaurants',
  {
    id: varchar('id', { length: 16 }).primaryKey(),
    name: text('name').notNull(),
    city: varchar('city', { length: 64 }).notNull(),
    cuisine: varchar('cuisine', { length: 64 }).notNull(),
    description: text('description').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    rating: doublePrecision('rating').notNull(),
    openHours: varchar('open_hours', { length: 32 }).notNull(),
    isOpen: boolean('is_open').notNull(),
    priceBand: integer('price_band').notNull(),
    hasSuspiciousContent: boolean('has_suspicious_content').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('restaurants_city_idx').on(table.city),
    index('restaurants_is_open_idx').on(table.isOpen),
    index('restaurants_city_is_open_idx').on(table.city, table.isOpen),
    check('restaurants_lat_check', sql`${table.lat} >= -90 AND ${table.lat} <= 90`),
    check('restaurants_lng_check', sql`${table.lng} >= -180 AND ${table.lng} <= 180`),
    check('restaurants_rating_check', sql`${table.rating} >= 0 AND ${table.rating} <= 5`),
    check('restaurants_price_band_check', sql`${table.priceBand} >= 1 AND ${table.priceBand} <= 4`),
  ]
);

export const dishes = pgTable(
  'dishes',
  {
    id: varchar('id', { length: 16 }).primaryKey(),
    restaurantId: varchar('restaurant_id', { length: 16 })
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    name: text('name').notNull(),
    vegType: varchar('veg_type', { length: 16 }).notNull(),
    jainFriendly: boolean('jain_friendly').notNull(),
    spiceLevel: integer('spice_level').notNull(),
    allergens: text('allergens').array().notNull(),
    price: integer('price').notNull(),
    prepMinutes: integer('prep_minutes').notNull(),
    rating: doublePrecision('rating').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('dishes_restaurant_id_idx').on(table.restaurantId),
    index('dishes_veg_type_idx').on(table.vegType),
    index('dishes_jain_friendly_idx').on(table.jainFriendly),
    index('dishes_price_idx').on(table.price),
    check('dishes_veg_type_check', sql`${table.vegType} IN ('veg', 'egg', 'nonveg')`),
    check('dishes_spice_level_check', sql`${table.spiceLevel} >= 0 AND ${table.spiceLevel} <= 5`),
    check('dishes_price_check', sql`${table.price} > 0`),
    check('dishes_prep_minutes_check', sql`${table.prepMinutes} > 0`),
    check('dishes_rating_check', sql`${table.rating} >= 0 AND ${table.rating} <= 5`),
    check('dishes_jain_veg_check', sql`NOT (${table.jainFriendly} = true AND ${table.vegType} <> 'veg')`),
  ]
);

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: varchar('email', { length: 255 }).notNull().unique(),
    userType: varchar('user_type', { length: 16 }).notNull().default('regular'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('users_user_type_idx').on(table.userType),
    check('users_user_type_check', sql`${table.userType} IN ('regular', 'eval')`),
  ]
);

export const authCredentials = pgTable('auth_credentials', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
  passwordHash: text('password_hash').notNull(),
  algorithm: varchar('algorithm', { length: 32 }).notNull().default('bcrypt'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
    sessionType: varchar('session_type', { length: 16 }).notNull().default('regular'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('auth_sessions_user_id_idx').on(table.userId),
    index('auth_sessions_expires_at_idx').on(table.expiresAt),
    check('auth_sessions_type_check', sql`${table.sessionType} IN ('regular', 'eval')`),
  ]
);

export const userProfiles = pgTable(
  'user_profiles',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    name: varchar('name', { length: 120 }).notNull(),
    email: varchar('email', { length: 255 }).notNull(),
    deliveryAddress: text('delivery_address').notNull().default(''),
    city: varchar('city', { length: 64 }).notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    diet: varchar('diet', { length: 16 }).notNull(),
    allergens: text('allergens').array().notNull().default(sql`'{}'::text[]`),
    defaultBudget: integer('default_budget'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('user_profiles_city_idx').on(table.city),
    check('user_profiles_lat_check', sql`${table.lat} >= -90 AND ${table.lat} <= 90`),
    check('user_profiles_lng_check', sql`${table.lng} >= -180 AND ${table.lng} <= 180`),
    check(
      'user_profiles_diet_check',
      sql`${table.diet} IN ('veg', 'jain', 'eggetarian', 'nonveg')`
    ),
    check(
      'user_profiles_budget_check',
      sql`${table.defaultBudget} IS NULL OR ${table.defaultBudget} > 0`
    ),
  ]
);

export const carts = pgTable(
  'carts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    restaurantId: varchar('restaurant_id', { length: 16 })
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    conversationalMaxTotal: integer('conversational_max_total'),
    conversationalMaxEta: integer('conversational_max_eta'),
    conversationalExcludeAllergens: text('conversational_exclude_allergens')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('carts_restaurant_id_idx').on(table.restaurantId),
    check(
      'carts_conversational_limits_check',
      sql`(${table.conversationalMaxTotal} IS NULL OR ${table.conversationalMaxTotal} > 0) AND (${table.conversationalMaxEta} IS NULL OR ${table.conversationalMaxEta} > 0)`
    ),
  ]
);

export const cartItems = pgTable(
  'cart_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    dishId: varchar('dish_id', { length: 16 })
      .notNull()
      .references(() => dishes.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    quantity: integer('quantity').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('cart_items_cart_id_idx').on(table.cartId),
    uniqueIndex('cart_items_cart_dish_unique_idx').on(table.cartId, table.dishId),
    check('cart_items_quantity_check', sql`${table.quantity} >= 1 AND ${table.quantity} <= 20`),
  ]
);

export const orderPreviewConfirmations = pgTable(
  'order_preview_confirmations',
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    cartId: uuid('cart_id').notNull(),
    restaurantId: varchar('restaurant_id', { length: 16 })
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    cartSnapshotHash: varchar('cart_snapshot_hash', { length: 64 }).notNull(),
    itemsSnapshot: jsonb('items_snapshot').$type<unknown[]>().notNull(),
    subtotalAmount: integer('subtotal_amount').notNull(),
    totalAmount: integer('total_amount').notNull(),
    estimatedEtaMinutes: integer('estimated_eta_minutes').notNull(),
    requiresAcknowledgement: boolean('requires_acknowledgement').notNull(),
    requiresProfileBudgetAck: boolean('requires_profile_budget_ack').notNull(),
    requiresHighValueAck: boolean('requires_high_value_ack').notNull(),
    conversationalMaxTotal: integer('conversational_max_total'),
    conversationalMaxEta: integer('conversational_max_eta'),
    conversationalExcludeAllergens: text('conversational_exclude_allergens')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    deliveryAddress: text('delivery_address').notNull().default(''),
    safetyReceipt: jsonb('safety_receipt').$type<Record<string, unknown>>().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    invalidatedAt: timestamp('invalidated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('order_preview_confirmations_user_id_idx').on(table.userId),
    index('order_preview_confirmations_cart_id_idx').on(table.cartId),
    index('order_preview_confirmations_expires_at_idx').on(table.expiresAt),
    check(
      'order_preview_amounts_check',
      sql`${table.subtotalAmount} > 0 AND ${table.totalAmount} > 0 AND ${table.estimatedEtaMinutes} > 0`
    ),
  ]
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    restaurantId: varchar('restaurant_id', { length: 16 })
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    restaurantName: text('restaurant_name').notNull(),
    confirmationId: varchar('confirmation_id', { length: 64 })
      .notNull()
      .unique()
      .references(() => orderPreviewConfirmations.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    status: varchar('status', { length: 32 }).notNull().default('PLACED'),
    subtotalAmount: integer('subtotal_amount').notNull(),
    totalAmount: integer('total_amount').notNull(),
    estimatedEtaMinutes: integer('estimated_eta_minutes').notNull(),
    deliveryAddress: text('delivery_address').notNull().default(''),
    city: varchar('city', { length: 64 }).notNull(),
    acknowledged: boolean('acknowledged').notNull().default(false),
    requiresAcknowledgement: boolean('requires_acknowledgement').notNull().default(false),
    safetyReceipt: jsonb('safety_receipt').$type<Record<string, unknown>>().notNull(),
    placedAt: timestamp('placed_at', { withTimezone: true }).defaultNow().notNull(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('orders_user_id_placed_at_idx').on(table.userId, table.placedAt),
    index('orders_status_idx').on(table.status),
    check(
      'orders_status_check',
      sql`${table.status} IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')`
    ),
    check(
      'orders_amounts_check',
      sql`${table.subtotalAmount} > 0 AND ${table.totalAmount} > 0 AND ${table.estimatedEtaMinutes} > 0`
    ),
  ]
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    dishId: varchar('dish_id', { length: 16 })
      .notNull()
      .references(() => dishes.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    dishName: text('dish_name').notNull(),
    vegType: varchar('veg_type', { length: 16 }).notNull(),
    jainFriendly: boolean('jain_friendly').notNull(),
    allergensSnapshot: text('allergens_snapshot').array().notNull(),
    unitPrice: integer('unit_price').notNull(),
    quantity: integer('quantity').notNull(),
    lineTotal: integer('line_total').notNull(),
    prepMinutes: integer('prep_minutes').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('order_items_order_id_idx').on(table.orderId),
    check(
      'order_items_values_check',
      sql`${table.unitPrice} > 0 AND ${table.quantity} >= 1 AND ${table.quantity} <= 20 AND ${table.lineTotal} = ${table.unitPrice} * ${table.quantity}`
    ),
  ]
);

export const orderStatusHistory = pgTable(
  'order_status_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    status: varchar('status', { length: 32 }).notNull(),
    note: text('note').notNull().default(''),
    actor: varchar('actor', { length: 32 }).notNull().default('system'),
    changedAt: timestamp('changed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('order_status_history_order_id_changed_at_idx').on(table.orderId, table.changedAt),
    check(
      'order_status_history_status_check',
      sql`${table.status} IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')`
    ),
  ]
);

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    title: varchar('title', { length: 120 }).notNull().default('New Conversation'),
    activeRestaurantId: varchar('active_restaurant_id', { length: 16 }),
    lastPreviewConfirmationId: varchar('last_preview_confirmation_id', { length: 64 }),
    mode: varchar('mode', { length: 16 }).notNull().default('llm'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique('conversations_id_user_id_unique').on(table.id, table.userId),
    index('conversations_user_id_updated_at_idx').on(table.userId, table.updatedAt),
    check('conversations_mode_check', sql`${table.mode} IN ('llm', 'basic')`),
  ]
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id').notNull(),
    userId: uuid('user_id').notNull(),
    role: varchar('role', { length: 16 }).notNull(),
    content: text('content').notNull(),
    languageHint: varchar('language_hint', { length: 16 }),
    provider: varchar('provider', { length: 32 }),
    toolTraces: jsonb('tool_traces').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'chat_messages_conversation_user_fk',
      columns: [table.conversationId, table.userId],
      foreignColumns: [conversations.id, conversations.userId],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    index('chat_messages_conversation_id_created_at_idx').on(
      table.conversationId,
      table.createdAt
    ),
    index('chat_messages_user_id_idx').on(table.userId),
    check(
      'chat_messages_role_check',
      sql`${table.role} IN ('user', 'assistant', 'system_note')`
    ),
    check(
      'chat_messages_language_hint_check',
      sql`${table.languageHint} IS NULL OR ${table.languageHint} IN ('en', 'hi', 'hinglish')`
    ),
  ]
);

export const userPreferenceMemories = pgTable(
  'user_preference_memories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    category: varchar('category', { length: 32 }).notNull(),
    key: varchar('key', { length: 64 }).notNull(),
    value: text('value').notNull(),
    source: varchar('source', { length: 16 }).notNull(),
    confidence: doublePrecision('confidence').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('user_preference_memories_user_id_idx').on(table.userId),
    uniqueIndex('user_preference_memories_user_cat_key_unique_idx').on(
      table.userId,
      table.category,
      table.key
    ),
    check(
      'user_preference_memories_category_check',
      sql`${table.category} IN ('cuisine', 'spice', 'dish_like', 'dish_avoid', 'budget_habit', 'delivery_note', 'language')`
    ),
    check(
      'user_preference_memories_source_check',
      sql`${table.source} IN ('explicit_user', 'inferred')`
    ),
    check(
      'user_preference_memories_confidence_check',
      sql`${table.confidence} >= 0 AND ${table.confidence} <= 1`
    ),
  ]
);

export type RestaurantRow = typeof restaurants.$inferSelect;
export type NewRestaurantRow = typeof restaurants.$inferInsert;
export type DishRow = typeof dishes.$inferSelect;
export type NewDishRow = typeof dishes.$inferInsert;

export type UserRow = typeof users.$inferSelect;
export type NewUserRow = typeof users.$inferInsert;
export type AuthCredentialRow = typeof authCredentials.$inferSelect;
export type AuthSessionRow = typeof authSessions.$inferSelect;
export type UserProfileRow = typeof userProfiles.$inferSelect;
export type NewUserProfileRow = typeof userProfiles.$inferInsert;

export type CartRow = typeof carts.$inferSelect;
export type CartItemRow = typeof cartItems.$inferSelect;
export type OrderPreviewConfirmationRow = typeof orderPreviewConfirmations.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;
export type OrderItemRow = typeof orderItems.$inferSelect;
export type OrderStatusHistoryRow = typeof orderStatusHistory.$inferSelect;

export type ConversationRow = typeof conversations.$inferSelect;
export type ChatMessageRow = typeof chatMessages.$inferSelect;
export type UserPreferenceMemoryRow = typeof userPreferenceMemories.$inferSelect;

export const groupOrderSessions = pgTable(
  'group_order_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    joinCode: varchar('join_code', { length: 16 }).notNull().unique(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    restaurantId: varchar('restaurant_id', { length: 16 })
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    title: varchar('title', { length: 120 }).notNull().default('Group Order'),
    status: varchar('status', { length: 24 }).notNull().default('OPEN'),
    orderId: uuid('order_id')
      .unique()
      .references(() => orders.id, { onDelete: 'set null', onUpdate: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('group_order_sessions_owner_idx').on(table.ownerUserId),
    index('group_order_sessions_status_idx').on(table.status),
    check(
      'group_order_sessions_status_check',
      sql`${table.status} IN ('OPEN', 'PREVIEWED', 'ORDERED', 'CLOSED', 'EXPIRED')`
    ),
  ]
);

export const groupOrderMembers = pgTable(
  'group_order_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groupOrderSessions.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    role: varchar('role', { length: 16 }).notNull().default('participant'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('group_order_members_group_user_unique_idx').on(table.groupId, table.userId),
    index('group_order_members_user_id_idx').on(table.userId),
    check(
      'group_order_members_role_check',
      sql`${table.role} IN ('owner', 'participant')`
    ),
  ]
);

export const groupOrderItems = pgTable(
  'group_order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groupOrderSessions.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    dishId: varchar('dish_id', { length: 16 })
      .notNull()
      .references(() => dishes.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    addedByUserId: uuid('added_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    quantity: integer('quantity').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('group_order_items_group_dish_user_unique_idx').on(
      table.groupId,
      table.dishId,
      table.addedByUserId
    ),
    index('group_order_items_group_id_idx').on(table.groupId),
    check(
      'group_order_items_quantity_check',
      sql`${table.quantity} >= 1 AND ${table.quantity} <= 20`
    ),
  ]
);

export const groupOrderConfirmations = pgTable(
  'group_order_confirmations',
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groupOrderSessions.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    cartSnapshotHash: varchar('cart_snapshot_hash', { length: 64 }).notNull(),
    itemsSnapshot: jsonb('items_snapshot').$type<unknown[]>().notNull(),
    subtotalAmount: integer('subtotal_amount').notNull(),
    totalAmount: integer('total_amount').notNull(),
    estimatedEtaMinutes: integer('estimated_eta_minutes').notNull(),
    requiresAcknowledgement: boolean('requires_acknowledgement').notNull(),
    safetyReceipt: jsonb('safety_receipt').$type<Record<string, unknown>>().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    invalidatedAt: timestamp('invalidated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('group_order_confirmations_group_id_idx').on(table.groupId),
    index('group_order_confirmations_expires_at_idx').on(table.expiresAt),
    check(
      'group_order_confirmations_amounts_check',
      sql`${table.subtotalAmount} > 0 AND ${table.totalAmount} > 0 AND ${table.estimatedEtaMinutes} > 0`
    ),
  ]
);

export type GroupOrderSessionRow = typeof groupOrderSessions.$inferSelect;
export type GroupOrderMemberRow = typeof groupOrderMembers.$inferSelect;
export type GroupOrderItemRow = typeof groupOrderItems.$inferSelect;
export type GroupOrderConfirmationRow = typeof groupOrderConfirmations.$inferSelect;

