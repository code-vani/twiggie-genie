import { eq, inArray } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createDrizzleChatStore } from '../backend/chat/store.ts';
import { getDb, isDatabaseConfigured } from '../database/connection.ts';
import {
  chatMessages,
  conversations,
  userPreferenceMemories,
  users,
} from '../database/schema.ts';

function extractPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const err = error as { code?: unknown; cause?: unknown };
  if (typeof err.code === 'string') return err.code;
  if (err.cause && typeof err.cause === 'object') {
    const cause = err.cause as { code?: unknown };
    if (typeof cause.code === 'string') return cause.code;
  }
  return undefined;
}

function extractPgConstraintName(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const err = error as { constraint?: unknown; cause?: unknown };
  if (typeof err.constraint === 'string') return err.constraint;
  if (err.cause && typeof err.cause === 'object') {
    const cause = err.cause as { constraint?: unknown };
    if (typeof cause.constraint === 'string') return cause.constraint;
  }
  return undefined;
}

/**
 * Live PostgreSQL constraint & concurrency regression tests for Phase 4A.
 *
 * Unlike the in-memory store-level tests in tests/chatStore.test.ts, these tests
 * exercise real PostgreSQL enforcement:
 * 1. Direct SQL insert bypassing the store layer to verify
 *    `chat_messages_conversation_user_fk` rejects mismatched (conversation_id, user_id)
 *    and that deleting the owning user cascades to `conversations` and `chat_messages`.
 * 2. Concurrent `DrizzleChatStore.upsertMemory` calls to verify transactional
 *    `ON CONFLICT DO UPDATE ... WHERE source <> 'explicit_user'` precedence.
 *
 * Requires DATABASE_URL to be configured and migration 0004 applied.
 * Automatically skipped in shells where DATABASE_URL is not injected.
 */
describe.skipIf(!isDatabaseConfigured())(
  'Phase 4A — PostgreSQL Composite Ownership FK & Memory Upsert Concurrency',
  () => {
    it('rejects inserting a message with User B ID into User A conversation via database constraint and cascades deletes', async () => {
      const db = getDb();
      const createdUserIds: string[] = [];

      try {
        const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
        const [userA] = await db
          .insert(users)
          .values({
            email: `phase4a-fk-a-${suffix}@eval.local`,
            userType: 'eval',
          })
          .returning();
        createdUserIds.push(userA.id);

        const [userB] = await db
          .insert(users)
          .values({
            email: `phase4a-fk-b-${suffix}@eval.local`,
            userType: 'eval',
          })
          .returning();
        createdUserIds.push(userB.id);

        const [convA] = await db
          .insert(conversations)
          .values({
            userId: userA.id,
            title: 'User A DB Constraint Test',
            mode: 'llm',
          })
          .returning();

        // Direct DB insert bypassing the store layer: User B writing into User A's conversation
        let caughtError: unknown = null;
        try {
          await db.insert(chatMessages).values({
            conversationId: convA.id,
            userId: userB.id,
            role: 'user',
            content: 'Cross-user database constraint probe',
          });
        } catch (err) {
          caughtError = err;
        }

        expect(caughtError).not.toBeNull();
        expect(extractPgErrorCode(caughtError)).toBe('23503');
        expect(extractPgConstraintName(caughtError)).toBe('chat_messages_conversation_user_fk');

        // Confirm no mismatched message row exists
        const afterReject = await db
          .select()
          .from(chatMessages)
          .where(eq(chatMessages.conversationId, convA.id));
        expect(afterReject).toHaveLength(0);

        // Valid insert by owning User A succeeds
        const [msgA] = await db
          .insert(chatMessages)
          .values({
            conversationId: convA.id,
            userId: userA.id,
            role: 'user',
            content: 'Valid owner message',
          })
          .returning();
        expect(msgA.conversationId).toBe(convA.id);
        expect(msgA.userId).toBe(userA.id);

        // Deleting User A cascades deletion to conversations and chat_messages
        await db.delete(users).where(eq(users.id, userA.id));
        createdUserIds.splice(createdUserIds.indexOf(userA.id), 1);

        const convAfterCascade = await db
          .select()
          .from(conversations)
          .where(eq(conversations.id, convA.id));
        expect(convAfterCascade).toHaveLength(0);

        const msgsAfterCascade = await db
          .select()
          .from(chatMessages)
          .where(eq(chatMessages.id, msgA.id));
        expect(msgsAfterCascade).toHaveLength(0);
      } finally {
        if (createdUserIds.length > 0) {
          await db.delete(users).where(inArray(users.id, createdUserIds));
        }
      }
    });

    it('preserves explicit_user precedence and uniqueness under concurrent DrizzleChatStore.upsertMemory calls', async () => {
      const db = getDb();
      const chatStore = createDrizzleChatStore(getDb);
      const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;

      const [user] = await db
        .insert(users)
        .values({
          email: `phase4a-upsert-${suffix}@eval.local`,
          userType: 'eval',
        })
        .returning();

      try {
        await Promise.all([
          chatStore.upsertMemory(user.id, {
            category: 'spice',
            key: 'preferred_heat',
            value: 'hot',
            source: 'inferred',
            confidence: 0.65,
          }),
          chatStore.upsertMemory(user.id, {
            category: 'spice',
            key: 'preferred_heat',
            value: 'mild',
            source: 'explicit_user',
            confidence: 1,
          }),
          chatStore.upsertMemory(user.id, {
            category: 'spice',
            key: 'preferred_heat',
            value: 'extra_hot',
            source: 'inferred',
            confidence: 0.99,
          }),
        ]);

        const rows = await db
          .select()
          .from(userPreferenceMemories)
          .where(eq(userPreferenceMemories.userId, user.id));

        expect(rows).toHaveLength(1);
        expect(rows[0].source).toBe('explicit_user');
        expect(rows[0].value).toBe('mild');

        // Subsequent inferred upsert cannot overwrite explicit_user
        const blocked = await chatStore.upsertMemory(user.id, {
          category: 'spice',
          key: 'preferred_heat',
          value: 'fiery',
          source: 'inferred',
          confidence: 1,
        });
        expect(blocked.source).toBe('explicit_user');
        expect(blocked.value).toBe('mild');
      } finally {
        await db.delete(users).where(eq(users.id, user.id));
      }
    });
  }
);
