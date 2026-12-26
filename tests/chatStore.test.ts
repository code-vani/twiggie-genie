import { getTableConfig } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  assertNoSecretText,
  ChatConflictError,
  ChatForbiddenError,
  ChatNotFoundError,
  ChatValidationError,
  sanitizeJsonForPersistence,
} from '../backend/chat/store.ts';
import { chatMessages, conversations } from '../database/schema.ts';
import type { PreferenceMemoryCategory } from '../shared/types/chat.ts';
import { InMemoryAuthStore } from './helpers/inMemoryAuthStore.ts';
import { InMemoryChatStore } from './helpers/inMemoryChatStore.ts';

async function createTestUser(
  authStore: InMemoryAuthStore,
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg' = 'jain',
  allergens: string[] = ['peanut']
) {
  const { token } = await authStore.createEvalToken({
    diet,
    allergens,
    city: 'Bengaluru',
    budget: 500,
  });
  const session = await authStore.authenticateToken(token);
  const profile = await authStore.getProfile(session.userId);
  return { userId: session.userId, profile };
}

describe('Phase 4A — Chat, Message & Preference Memory Persistence', () => {
  let authStore: InMemoryAuthStore;
  let chatStore: InMemoryChatStore;

  beforeEach(() => {
    authStore = new InMemoryAuthStore();
    chatStore = new InMemoryChatStore();
  });

  it('creates, lists, retrieves, and updates conversations with mode validation', async () => {
    const user = await createTestUser(authStore);

    const conv1 = await chatStore.createConversation(user.userId, {
      title: 'Friday Jain Dinner',
      activeRestaurantId: 'R109',
      mode: 'llm',
    });
    const conv2 = await chatStore.createConversation(user.userId, {
      title: 'Quick Lunch',
      mode: 'basic',
    });

    expect(conv1.mode).toBe('llm');
    expect(conv1.activeRestaurantId).toBe('R109');
    expect(conv1.lastPreviewConfirmationId).toBeNull();
    expect(conv2.mode).toBe('basic');

    const fetched = await chatStore.getConversation(user.userId, conv1.id);
    expect(fetched.title).toBe('Friday Jain Dinner');

    const updated = await chatStore.updateConversation(user.userId, conv1.id, {
      title: 'Updated Dinner',
      lastPreviewConfirmationId: 'conf_sample_123',
      mode: 'basic',
    });
    expect(updated.title).toBe('Updated Dinner');
    expect(updated.lastPreviewConfirmationId).toBe('conf_sample_123');
    expect(updated.mode).toBe('basic');

    const list = await chatStore.listConversations(user.userId);
    expect(list.map((c) => c.id)).toEqual([conv1.id, conv2.id]);

    await expect(
      chatStore.createConversation(user.userId, {
        title: 'Bad Mode',
        mode: 'invalid' as 'llm',
      })
    ).rejects.toThrow(ChatValidationError);
  });

  it('persists chat messages in strict chronological order and strips secret keys/values from metadata and tool traces', async () => {
    const user = await createTestUser(authStore);
    const conv = await chatStore.createConversation(user.userId, { title: 'Order Chat' });

    const m1 = await chatStore.appendMessage(user.userId, {
      conversationId: conv.id,
      role: 'user',
      content: '300 ke andar veg biryani dikhao',
      languageHint: 'hinglish',
    });
    const m2 = await chatStore.appendMessage(user.userId, {
      conversationId: conv.id,
      role: 'assistant',
      content: 'Found matching options in Bengaluru.',
      languageHint: 'hinglish',
      provider: 'gemini',
      toolTraces: [
        {
          callId: 'call_1',
          toolName: 'search_restaurants',
          ok: true,
          durationMs: 42,
          inputSummary: {
            query: 'biryani',
            authorization: 'Bearer secret_should_be_stripped',
            token: 'tg_should_be_stripped',
          } as Record<string, unknown>,
          resultSummary: {
            totalMatched: 4,
            note: 'connected to postgresql://user:pass@host/db',
          },
        },
      ],
      metadata: {
        apiKey: 'AIzaShouldBeStripped123456789012345678',
        confirmationId: 'conf_ok_1',
      },
    });
    const m3 = await chatStore.appendMessage(user.userId, {
      conversationId: conv.id,
      role: 'system_note',
      content: 'Basic Mode fallback activated.',
      languageHint: 'en',
      provider: 'basic',
    });

    const ordered = await chatStore.listMessages(user.userId, conv.id);
    expect(ordered.map((m) => m.id)).toEqual([m1.id, m2.id, m3.id]);
    expect(ordered[0].role).toBe('user');
    expect(ordered[1].role).toBe('assistant');
    expect(ordered[2].role).toBe('system_note');

    // Secret keys and credential patterns must never be stored
    const serialized = JSON.stringify(ordered[1]);
    expect(serialized).not.toContain('secret_should_be_stripped');
    expect(serialized).not.toContain('tg_should_be_stripped');
    expect(serialized).not.toContain('AIzaShouldBeStripped');
    expect(serialized).not.toContain('postgresql://user:pass');
    expect(serialized).toContain('[REDACTED]');
    expect(ordered[1].metadata.confirmationId).toBe('conf_ok_1');

    // Credential strings directly in message content are rejected
    await expect(
      chatStore.appendMessage(user.userId, {
        conversationId: conv.id,
        role: 'user',
        content: 'My token is Bearer abcdefghijklmnopqrstuvwx',
      })
    ).rejects.toThrow(ChatValidationError);
  });

  it('deletes a conversation and cascades deletion of its messages only', async () => {
    const user = await createTestUser(authStore);
    const convA = await chatStore.createConversation(user.userId, { title: 'Conv A' });
    const convB = await chatStore.createConversation(user.userId, { title: 'Conv B' });

    await chatStore.appendMessage(user.userId, {
      conversationId: convA.id,
      role: 'user',
      content: 'Message in A',
    });
    await chatStore.appendMessage(user.userId, {
      conversationId: convB.id,
      role: 'user',
      content: 'Message in B',
    });

    await chatStore.deleteConversation(user.userId, convA.id);

    await expect(chatStore.getConversation(user.userId, convA.id)).rejects.toThrow(
      ChatNotFoundError
    );
    await expect(chatStore.listMessages(user.userId, convA.id)).rejects.toThrow(
      ChatNotFoundError
    );
    expect(chatStore.messages.size).toBe(1);

    const remainingB = await chatStore.listMessages(user.userId, convB.id);
    expect(remainingB).toHaveLength(1);
    expect(remainingB[0].content).toBe('Message in B');
  });

  it('enforces strict user ownership and cross-user isolation on conversations, messages, and memories', async () => {
    const userA = await createTestUser(authStore);
    const userB = await createTestUser(authStore);

    const convA = await chatStore.createConversation(userA.userId, { title: 'A Private' });
    await chatStore.appendMessage(userA.userId, {
      conversationId: convA.id,
      role: 'user',
      content: 'Private message for A',
    });
    const memA = await chatStore.createMemory(userA.userId, {
      category: 'cuisine',
      key: 'favorite',
      value: 'South Indian',
      source: 'explicit_user',
      confidence: 1,
    });

    // User B cannot see A's conversations or memories
    expect(await chatStore.listConversations(userB.userId)).toEqual([]);
    expect(await chatStore.listMemories(userB.userId)).toEqual([]);

    // User B cannot read/update/delete/append to A's conversation
    await expect(chatStore.getConversation(userB.userId, convA.id)).rejects.toThrow(
      ChatForbiddenError
    );
    await expect(
      chatStore.updateConversation(userB.userId, convA.id, { title: 'Hijack' })
    ).rejects.toThrow(ChatForbiddenError);
    await expect(chatStore.deleteConversation(userB.userId, convA.id)).rejects.toThrow(
      ChatForbiddenError
    );
    await expect(chatStore.listMessages(userB.userId, convA.id)).rejects.toThrow(
      ChatForbiddenError
    );
    await expect(
      chatStore.appendMessage(userB.userId, {
        conversationId: convA.id,
        role: 'user',
        content: 'Injected cross-user message',
      })
    ).rejects.toThrow(ChatForbiddenError);

    // User B cannot read/update/delete A's memory
    await expect(chatStore.getMemory(userB.userId, memA.id)).rejects.toThrow(
      ChatForbiddenError
    );
    await expect(
      chatStore.updateMemory(userB.userId, memA.id, { value: 'Overwritten' })
    ).rejects.toThrow(ChatForbiddenError);
    await expect(chatStore.deleteMemory(userB.userId, memA.id)).rejects.toThrow(
      ChatForbiddenError
    );

    // Same (category, key) for User B is cleanly isolated from User A
    const memB = await chatStore.createMemory(userB.userId, {
      category: 'cuisine',
      key: 'favorite',
      value: 'North Indian',
      source: 'explicit_user',
      confidence: 0.9,
    });
    expect(memB.id).not.toBe(memA.id);
    expect((await chatStore.getMemory(userA.userId, memA.id)).value).toBe('South Indian');
    expect((await chatStore.getMemory(userB.userId, memB.id)).value).toBe('North Indian');
  });

  it('supports preference memory CRUD, unique (user, category, key) constraint, and confidence validation', async () => {
    const user = await createTestUser(authStore);

    const created = await chatStore.createMemory(user.userId, {
      category: 'spice',
      key: 'Default Level',
      value: 'mild',
      source: 'inferred',
      confidence: 0.72,
    });
    expect(created.key).toBe('default_level');
    expect(created.confidence).toBe(0.72);

    // Duplicate (user, category, key) rejected
    await expect(
      chatStore.createMemory(user.userId, {
        category: 'spice',
        key: 'default_level',
        value: 'hot',
        source: 'explicit_user',
        confidence: 1,
      })
    ).rejects.toThrow(ChatConflictError);

    // Invalid confidence values rejected
    for (const bad of [-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        chatStore.upsertMemory(user.userId, {
          category: 'budget_habit',
          key: 'weekday',
          value: '350',
          source: 'inferred',
          confidence: bad,
        })
      ).rejects.toThrow(ChatValidationError);
    }

    // Secret values rejected
    await expect(
      chatStore.createMemory(user.userId, {
        category: 'delivery_note',
        key: 'auth',
        value: 'postgresql://neondb_owner:secret@ep.neon.tech/db',
        source: 'explicit_user',
        confidence: 1,
      })
    ).rejects.toThrow(ChatValidationError);

    // Upsert upgrades inferred memory to explicit_user
    const upgraded = await chatStore.upsertMemory(user.userId, {
      category: 'spice',
      key: 'default_level',
      value: 'medium',
      source: 'explicit_user',
      confidence: 1,
    });
    expect(upgraded.id).toBe(created.id);
    expect(upgraded.value).toBe('medium');
    expect(upgraded.source).toBe('explicit_user');

    // Inferred upsert must NOT overwrite explicit_user memory
    const blockedOverwrite = await chatStore.upsertMemory(user.userId, {
      category: 'spice',
      key: 'default_level',
      value: 'very hot',
      source: 'inferred',
      confidence: 0.99,
    });
    expect(blockedOverwrite.value).toBe('medium');
    expect(blockedOverwrite.source).toBe('explicit_user');

    // Inferred updateMemory must reject downgrading explicit_user memory
    await expect(
      chatStore.updateMemory(user.userId, created.id, {
        value: 'very hot',
        source: 'inferred',
      })
    ).rejects.toThrow(ChatConflictError);

    // Explicit update & delete succeed
    const edited = await chatStore.updateMemory(user.userId, created.id, {
      value: 'mild',
      confidence: 0.95,
    });
    expect(edited.value).toBe('mild');
    expect(edited.confidence).toBe(0.95);

    await chatStore.deleteMemory(user.userId, created.id);
    expect(await chatStore.listMemories(user.userId)).toEqual([]);
  });

  it('prevents preference memories from storing or modifying hard diet and allergen profile rules', async () => {
    const user = await createTestUser(authStore, 'jain', ['peanut', 'dairy']);

    // Hard safety categories ('diet', 'allergens') are disallowed in preference memories
    for (const forbidden of ['diet', 'allergens', 'allergen', 'profile_diet']) {
      await expect(
        chatStore.createMemory(user.userId, {
          category: forbidden as PreferenceMemoryCategory,
          key: 'override',
          value: 'nonveg',
          source: 'inferred',
          confidence: 1,
        })
      ).rejects.toThrow(ChatValidationError);
    }

    // Storing soft preferences leaves user_profiles diet & allergens untouched
    await chatStore.createMemory(user.userId, {
      category: 'dish_like',
      key: 'weekend',
      value: 'paneer tikka',
      source: 'inferred',
      confidence: 0.8,
    });
    await chatStore.createMemory(user.userId, {
      category: 'language',
      key: 'preferred',
      value: 'hinglish',
      source: 'explicit_user',
      confidence: 1,
    });

    const profileAfter = await authStore.getProfile(user.userId);
    expect(profileAfter.diet).toBe('jain');
    expect(profileAfter.allergens).toEqual(['dairy', 'peanut']);
  });

  it('rejects inserting a message with User B ID into User A conversation at the store layer without mutating state', async () => {
    const userA = await createTestUser(authStore);
    const userB = await createTestUser(authStore);

    const convA = await chatStore.createConversation(userA.userId, { title: 'User A Only' });
    expect(await chatStore.listMessages(userA.userId, convA.id)).toEqual([]);

    // Store-level ownership guard (does not substitute for the PostgreSQL composite FK test
    // in tests/chatOwnershipConstraint.integration.test.ts).
    await expect(
      chatStore.appendMessage(userB.userId, {
        conversationId: convA.id,
        role: 'user',
        content: 'Cross-user write attempt',
      })
    ).rejects.toThrow(ChatForbiddenError);

    expect(chatStore.messages.size).toBe(0);
    expect(await chatStore.listMessages(userA.userId, convA.id)).toEqual([]);
  });

  it('declares a database-level composite unique key and ON DELETE CASCADE foreign key linking chat_messages to conversations(id, user_id)', () => {
    const convConfig = getTableConfig(conversations);
    const msgConfig = getTableConfig(chatMessages);

    const convUnique = convConfig.uniqueConstraints.find(
      (c) => c.name === 'conversations_id_user_id_unique'
    );
    expect(convUnique).toBeDefined();
    expect(convUnique!.columns.map((col) => col.name)).toEqual(['id', 'user_id']);

    // Verify no independent foreign keys remain on chat_messages
    expect(msgConfig.foreignKeys).toHaveLength(1);

    const compositeFk = msgConfig.foreignKeys[0];
    const ref = compositeFk.reference();
    expect(compositeFk.getName()).toBe('chat_messages_conversation_user_fk');
    expect(ref.columns.map((col) => col.name)).toEqual(['conversation_id', 'user_id']);
    expect(ref.foreignTable).toBe(conversations);
    expect(ref.foreignColumns.map((col) => col.name)).toEqual(['id', 'user_id']);
    expect(compositeFk.onDelete).toBe('cascade');
    expect(compositeFk.onUpdate).toBe('cascade');
  });

  it('redacts multiple bearer tokens and multiple database URLs within the same metadata string', async () => {
    const user = await createTestUser(authStore);
    const conv = await chatStore.createConversation(user.userId, { title: 'Redaction Test' });

    const rawNote =
      'first Bearer tok_alpha_111111 second Bearer tok_beta_222222 ' +
      'db1=postgresql://alice:pw1@host1/app db2=postgres://bob:pw2@host2/app ' +
      'legit=Paneer Butter Masala';

    const msg = await chatStore.appendMessage(user.userId, {
      conversationId: conv.id,
      role: 'assistant',
      content: 'Order summary ready.',
      metadata: {
        debugNote: rawNote,
        repeatCheck: rawNote,
      },
    });

    const note = String(msg.metadata.debugNote);
    expect(note).not.toContain('tok_alpha_111111');
    expect(note).not.toContain('tok_beta_222222');
    expect(note).not.toContain('alice:pw1');
    expect(note).not.toContain('bob:pw2');
    expect(note).toContain('legit=Paneer Butter Masala');
    expect((note.match(/\[REDACTED\]/g) ?? []).length).toBe(4);

    // Ensure repeated calls remain stateless (no regex lastIndex drift)
    const repeat = sanitizeJsonForPersistence({ text: rawNote }) as { text: string };
    expect(repeat.text).toBe(note);
  });

  it('avoids bearer false positives on ordinary phrases while rejecting actual bearer tokens', async () => {
    const user = await createTestUser(authStore);
    const conv = await chatStore.createConversation(user.userId, { title: 'Bearer Check' });

    const legitimatePhrases = [
      'Please note bearer responsibility at reception desk',
      'Show bearer certificate for pickup discount',
      'Carry bearer confirmation on arrival',
      'Extra spicy veg biryani 300 ke andar chahiye',
    ];
    for (const phrase of legitimatePhrases) {
      expect(() => assertNoSecretText(phrase, 'Message content')).not.toThrow();
      const saved = await chatStore.appendMessage(user.userId, {
        conversationId: conv.id,
        role: 'user',
        content: phrase,
      });
      // Content is preserved verbatim, never silently modified
      expect(saved.content).toBe(phrase);
    }

    const tokenSamples = [
      'Bearer secret_token_12345',
      'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123',
      'bearer 9a8b7c6d5e4f3a2b',
      'Authorization: Bearer AbCdEfGhIjKl',
      'My token is Bearer abcdefghijklmnopqrstuvwx',
    ];
    for (const sample of tokenSamples) {
      await expect(
        chatStore.appendMessage(user.userId, {
          conversationId: conv.id,
          role: 'user',
          content: sample,
        })
      ).rejects.toThrow(ChatValidationError);

      const redacted = sanitizeJsonForPersistence({ value: sample }) as { value: string };
      expect(redacted.value).toContain('[REDACTED]');
    }
  });

  it('handles concurrent memory upserts while preserving explicit_user precedence and uniqueness', async () => {
    const user = await createTestUser(authStore);

    // Explicit + inferred submitted simultaneously (inferred first)
    await Promise.all([
      chatStore.upsertMemory(user.userId, {
        category: 'spice',
        key: 'level',
        value: 'extra_hot',
        source: 'inferred',
        confidence: 0.7,
      }),
      chatStore.upsertMemory(user.userId, {
        category: 'spice',
        key: 'level',
        value: 'mild',
        source: 'explicit_user',
        confidence: 1,
      }),
    ]);

    const afterFirst = await chatStore.listMemories(user.userId);
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0].source).toBe('explicit_user');
    expect(afterFirst[0].value).toBe('mild');

    // Explicit + inferred submitted simultaneously (explicit first)
    await Promise.all([
      chatStore.upsertMemory(user.userId, {
        category: 'cuisine',
        key: 'primary',
        value: 'South Indian',
        source: 'explicit_user',
        confidence: 1,
      }),
      chatStore.upsertMemory(user.userId, {
        category: 'cuisine',
        key: 'primary',
        value: 'Continental',
        source: 'inferred',
        confidence: 0.9,
      }),
    ]);

    const cuisineMemories = (await chatStore.listMemories(user.userId)).filter(
      (m) => m.category === 'cuisine' && m.key === 'primary'
    );
    expect(cuisineMemories).toHaveLength(1);
    expect(cuisineMemories[0].source).toBe('explicit_user');
    expect(cuisineMemories[0].value).toBe('South Indian');
  });

  it('normalizes uppercase UUIDs consistently across ownership checks', async () => {
    const userA = await createTestUser(authStore);
    const userB = await createTestUser(authStore);
    const upperA = userA.userId.toUpperCase();
    const upperB = userB.userId.toUpperCase();

    const conv = await chatStore.createConversation(upperA, { title: 'Uppercase UUID Test' });
    expect(conv.userId).toBe(userA.userId.toLowerCase());

    const fetched = await chatStore.getConversation(upperA, conv.id.toUpperCase());
    expect(fetched.id).toBe(conv.id);

    const updated = await chatStore.updateConversation(upperA, conv.id.toUpperCase(), {
      title: 'Still Owner',
    });
    expect(updated.title).toBe('Still Owner');

    const msg = await chatStore.appendMessage(upperA, {
      conversationId: conv.id.toUpperCase(),
      role: 'user',
      content: 'One masala dosa',
    });
    expect(msg.userId).toBe(userA.userId.toLowerCase());

    const messages = await chatStore.listMessages(upperA, conv.id.toUpperCase());
    expect(messages).toHaveLength(1);

    await expect(chatStore.getConversation(upperB, conv.id.toUpperCase())).rejects.toThrow(
      ChatForbiddenError
    );

    const mem = await chatStore.createMemory(upperA, {
      category: 'delivery_note',
      key: 'gate',
      value: 'Ring bell twice',
      source: 'explicit_user',
      confidence: 1,
    });
    expect((await chatStore.getMemory(upperA, mem.id.toUpperCase())).value).toBe(
      'Ring bell twice'
    );
    await expect(chatStore.getMemory(upperB, mem.id.toUpperCase())).rejects.toThrow(
      ChatForbiddenError
    );
    await chatStore.deleteMemory(upperA, mem.id.toUpperCase());
    await chatStore.deleteConversation(upperA, conv.id.toUpperCase());
  });

  it('validates activeRestaurantId (varchar 16) and lastPreviewConfirmationId (varchar 64) lengths', async () => {
    const user = await createTestUser(authStore);

    // Exact boundary lengths succeed
    const exactConv = await chatStore.createConversation(user.userId, {
      title: 'Boundary Check',
      activeRestaurantId: 'R'.repeat(16),
    });
    expect(exactConv.activeRestaurantId).toBe('R'.repeat(16));

    const exactUpdated = await chatStore.updateConversation(user.userId, exactConv.id, {
      lastPreviewConfirmationId: 'c'.repeat(64),
    });
    expect(exactUpdated.lastPreviewConfirmationId).toBe('c'.repeat(64));

    // Over-length values fail with ChatValidationError instead of hitting PostgreSQL
    await expect(
      chatStore.createConversation(user.userId, {
        title: 'Too Long Restaurant',
        activeRestaurantId: 'R'.repeat(17),
      })
    ).rejects.toThrow(ChatValidationError);

    await expect(
      chatStore.updateConversation(user.userId, exactConv.id, {
        activeRestaurantId: 'R'.repeat(17),
      })
    ).rejects.toThrow(ChatValidationError);

    await expect(
      chatStore.updateConversation(user.userId, exactConv.id, {
        lastPreviewConfirmationId: 'c'.repeat(65),
      })
    ).rejects.toThrow(ChatValidationError);
  });
});
