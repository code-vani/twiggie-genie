import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  varchar,
} from 'drizzle-orm/pg-core';

/**
 * Phase 1B Drizzle ORM schema for Twiggy Genie on Neon PostgreSQL.
 * Preserves supplied restaurant IDs (R001..R120) and dish IDs (D0001..D3000).
 * Accepts dish spice_level 0 through 5 (matching audited dataset values) and
 * tracks prompt-injection flags via has_suspicious_content.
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

export type RestaurantRow = typeof restaurants.$inferSelect;
export type NewRestaurantRow = typeof restaurants.$inferInsert;
export type DishRow = typeof dishes.$inferSelect;
export type NewDishRow = typeof dishes.$inferInsert;
