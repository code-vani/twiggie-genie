ALTER TABLE "carts" ADD COLUMN "conversational_max_total" integer;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "conversational_max_eta" integer;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "conversational_exclude_allergens" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_conversational_limits_check" CHECK (("carts"."conversational_max_total" IS NULL OR "carts"."conversational_max_total" > 0) AND ("carts"."conversational_max_eta" IS NULL OR "carts"."conversational_max_eta" > 0));