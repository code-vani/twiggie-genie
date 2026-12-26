CREATE TABLE "chat_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" varchar(16) NOT NULL,
	"content" text NOT NULL,
	"language_hint" varchar(16),
	"provider" varchar(32),
	"tool_traces" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_messages_role_check" CHECK ("chat_messages"."role" IN ('user', 'assistant', 'system_note')),
	CONSTRAINT "chat_messages_language_hint_check" CHECK ("chat_messages"."language_hint" IS NULL OR "chat_messages"."language_hint" IN ('en', 'hi', 'hinglish'))
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" varchar(120) DEFAULT 'New Conversation' NOT NULL,
	"active_restaurant_id" varchar(16),
	"last_preview_confirmation_id" varchar(64),
	"mode" varchar(16) DEFAULT 'llm' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_id_user_id_unique" UNIQUE("id","user_id"),
	CONSTRAINT "conversations_mode_check" CHECK ("conversations"."mode" IN ('llm', 'basic'))
);
--> statement-breakpoint
CREATE TABLE "user_preference_memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"category" varchar(32) NOT NULL,
	"key" varchar(64) NOT NULL,
	"value" text NOT NULL,
	"source" varchar(16) NOT NULL,
	"confidence" double precision NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_preference_memories_category_check" CHECK ("user_preference_memories"."category" IN ('cuisine', 'spice', 'dish_like', 'dish_avoid', 'budget_habit', 'delivery_note', 'language')),
	CONSTRAINT "user_preference_memories_source_check" CHECK ("user_preference_memories"."source" IN ('explicit_user', 'inferred')),
	CONSTRAINT "user_preference_memories_confidence_check" CHECK ("user_preference_memories"."confidence" >= 0 AND "user_preference_memories"."confidence" <= 1)
);
--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_conversation_user_fk" FOREIGN KEY ("conversation_id","user_id") REFERENCES "public"."conversations"("id","user_id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "user_preference_memories" ADD CONSTRAINT "user_preference_memories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "chat_messages_conversation_id_created_at_idx" ON "chat_messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "chat_messages_user_id_idx" ON "chat_messages" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "conversations_user_id_updated_at_idx" ON "conversations" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "user_preference_memories_user_id_idx" ON "user_preference_memories" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_preference_memories_user_cat_key_unique_idx" ON "user_preference_memories" USING btree ("user_id","category","key");