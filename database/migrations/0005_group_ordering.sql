CREATE TABLE "group_order_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"join_code" varchar(16) NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"restaurant_id" varchar(16) NOT NULL,
	"title" varchar(120) DEFAULT 'Group Order' NOT NULL,
	"status" varchar(24) DEFAULT 'OPEN' NOT NULL,
	"order_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_order_sessions_join_code_unique" UNIQUE("join_code"),
	CONSTRAINT "group_order_sessions_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "group_order_sessions_status_check" CHECK ("group_order_sessions"."status" IN ('OPEN', 'PREVIEWED', 'ORDERED', 'CLOSED', 'EXPIRED'))
);
--> statement-breakpoint
CREATE TABLE "group_order_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" varchar(16) DEFAULT 'participant' NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_order_members_role_check" CHECK ("group_order_members"."role" IN ('owner', 'participant'))
);
--> statement-breakpoint
CREATE TABLE "group_order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"dish_id" varchar(16) NOT NULL,
	"added_by_user_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_order_items_quantity_check" CHECK ("group_order_items"."quantity" >= 1 AND "group_order_items"."quantity" <= 20)
);
--> statement-breakpoint
CREATE TABLE "group_order_confirmations" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"group_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"cart_snapshot_hash" varchar(64) NOT NULL,
	"items_snapshot" jsonb NOT NULL,
	"subtotal_amount" integer NOT NULL,
	"total_amount" integer NOT NULL,
	"estimated_eta_minutes" integer NOT NULL,
	"requires_acknowledgement" boolean NOT NULL,
	"safety_receipt" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"invalidated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_order_confirmations_amounts_check" CHECK ("group_order_confirmations"."subtotal_amount" > 0 AND "group_order_confirmations"."total_amount" > 0 AND "group_order_confirmations"."estimated_eta_minutes" > 0)
);
--> statement-breakpoint
ALTER TABLE "group_order_sessions" ADD CONSTRAINT "group_order_sessions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "group_order_sessions" ADD CONSTRAINT "group_order_sessions_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "group_order_sessions" ADD CONSTRAINT "group_order_sessions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "group_order_members" ADD CONSTRAINT "group_order_members_group_id_group_order_sessions_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group_order_sessions"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "group_order_members" ADD CONSTRAINT "group_order_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "group_order_items" ADD CONSTRAINT "group_order_items_group_id_group_order_sessions_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group_order_sessions"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "group_order_items" ADD CONSTRAINT "group_order_items_dish_id_dishes_id_fk" FOREIGN KEY ("dish_id") REFERENCES "public"."dishes"("id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "group_order_items" ADD CONSTRAINT "group_order_items_added_by_user_id_users_id_fk" FOREIGN KEY ("added_by_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "group_order_confirmations" ADD CONSTRAINT "group_order_confirmations_group_id_group_order_sessions_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group_order_sessions"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "group_order_confirmations" ADD CONSTRAINT "group_order_confirmations_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "group_order_sessions_owner_idx" ON "group_order_sessions" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "group_order_sessions_status_idx" ON "group_order_sessions" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "group_order_members_group_user_unique_idx" ON "group_order_members" USING btree ("group_id","user_id");--> statement-breakpoint
CREATE INDEX "group_order_members_user_id_idx" ON "group_order_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "group_order_items_group_dish_user_unique_idx" ON "group_order_items" USING btree ("group_id","dish_id","added_by_user_id");--> statement-breakpoint
CREATE INDEX "group_order_items_group_id_idx" ON "group_order_items" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "group_order_confirmations_group_id_idx" ON "group_order_confirmations" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "group_order_confirmations_expires_at_idx" ON "group_order_confirmations" USING btree ("expires_at");
