import crypto from 'node:crypto';
import {
  assertNoSecretText,
  assertValidUuid,
  ChatConflictError,
  ChatForbiddenError,
  ChatNotFoundError,
  ChatValidationError,
  normalizeActiveRestaurantId,
  normalizeConversationMode,
  normalizeConversationTitle,
  normalizeLanguageHint,
  normalizeMemoryCategory,
  normalizeMemoryConfidence,
  normalizeMemoryKey,
  normalizeMemorySource,
  normalizeMemoryValue,
  normalizeMessageRole,
  normalizePreviewConfirmationId,
  sanitizeJsonForPersistence,
  type ChatStore,
} from '../../backend/chat/store.ts';
import type {
  AppendChatMessageInput,
  ChatMessageDTO,
  ConversationDTO,
  CreateConversationInput,
  CreateMemoryInput,
  ToolTraceEntry,
  UpdateConversationInput,
  UpdateMemoryInput,
  UserPreferenceMemoryDTO,
} from '../../shared/types/chat.ts';

/**
 * In-memory mirror of `createDrizzleChatStore` used strictly by automated tests.
 * Never imported by production code.
 */
export class InMemoryChatStore implements ChatStore {
  readonly conversations = new Map<string, ConversationDTO>();
  readonly messages = new Map<string, ChatMessageDTO>();
  readonly memories = new Map<string, UserPreferenceMemoryDTO>();
  private clockSeq = 0;

  private nextTimestamp(): string {
    const ms = Date.now() + this.clockSeq++;
    return new Date(ms).toISOString();
  }

  private requireOwnedConversation(userId: string, conversationId: string): ConversationDTO {
    const validUserId = assertValidUuid(userId, 'userId');
    const validId = assertValidUuid(conversationId, 'conversationId');
    const row = this.conversations.get(validId);
    if (!row) {
      throw new ChatNotFoundError('Conversation not found.', 'CONVERSATION_NOT_FOUND');
    }
    if (row.userId.toLowerCase() !== validUserId) {
      throw new ChatForbiddenError(
        'Cannot access another user conversation.',
        'CONVERSATION_FORBIDDEN'
      );
    }
    return row;
  }

  private requireOwnedMemory(userId: string, memoryId: string): UserPreferenceMemoryDTO {
    const validUserId = assertValidUuid(userId, 'userId');
    const validId = assertValidUuid(memoryId, 'memoryId');
    const row = this.memories.get(validId);
    if (!row) {
      throw new ChatNotFoundError('Preference memory not found.', 'MEMORY_NOT_FOUND');
    }
    if (row.userId.toLowerCase() !== validUserId) {
      throw new ChatForbiddenError(
        'Cannot access another user preference memory.',
        'MEMORY_FORBIDDEN'
      );
    }
    return row;
  }

  async createConversation(
    userId: string,
    input: CreateConversationInput = {}
  ): Promise<ConversationDTO> {
    const validUserId = assertValidUuid(userId, 'userId');
    const now = this.nextTimestamp();
    const record: ConversationDTO = {
      id: crypto.randomUUID(),
      userId: validUserId,
      title: normalizeConversationTitle(input.title),
      activeRestaurantId: normalizeActiveRestaurantId(input.activeRestaurantId),
      lastPreviewConfirmationId: null,
      mode: normalizeConversationMode(input.mode),
      createdAt: now,
      updatedAt: now,
    };
    this.conversations.set(record.id, record);
    return { ...record };
  }

  async listConversations(userId: string): Promise<ConversationDTO[]> {
    const validUserId = assertValidUuid(userId, 'userId');
    return Array.from(this.conversations.values())
      .filter((c) => c.userId === validUserId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((c) => ({ ...c }));
  }

  async getConversation(userId: string, conversationId: string): Promise<ConversationDTO> {
    const validUserId = assertValidUuid(userId, 'userId');
    return { ...this.requireOwnedConversation(validUserId, conversationId) };
  }

  async updateConversation(
    userId: string,
    conversationId: string,
    input: UpdateConversationInput
  ): Promise<ConversationDTO> {
    const validUserId = assertValidUuid(userId, 'userId');
    const current = this.requireOwnedConversation(validUserId, conversationId);
    const updated: ConversationDTO = {
      ...current,
      title:
        input.title !== undefined ? normalizeConversationTitle(input.title) : current.title,
      mode: input.mode !== undefined ? normalizeConversationMode(input.mode) : current.mode,
      activeRestaurantId:
        input.activeRestaurantId !== undefined
          ? normalizeActiveRestaurantId(input.activeRestaurantId)
          : current.activeRestaurantId,
      lastPreviewConfirmationId:
        input.lastPreviewConfirmationId !== undefined
          ? normalizePreviewConfirmationId(input.lastPreviewConfirmationId)
          : current.lastPreviewConfirmationId,
      updatedAt: this.nextTimestamp(),
    };
    this.conversations.set(updated.id, updated);
    return { ...updated };
  }

  async deleteConversation(userId: string, conversationId: string): Promise<void> {
    const validUserId = assertValidUuid(userId, 'userId');
    const current = this.requireOwnedConversation(validUserId, conversationId);
    this.conversations.delete(current.id);
    // Cascade delete chat_messages belonging to this conversation
    for (const [msgId, msg] of this.messages.entries()) {
      if (msg.conversationId === current.id) {
        this.messages.delete(msgId);
      }
    }
  }

  async appendMessage(
    userId: string,
    input: AppendChatMessageInput
  ): Promise<ChatMessageDTO> {
    const validUserId = assertValidUuid(userId, 'userId');
    const conversation = this.requireOwnedConversation(validUserId, input.conversationId);
    const role = normalizeMessageRole(input.role);
    const languageHint = normalizeLanguageHint(input.languageHint);

    if (typeof input.content !== 'string' || input.content.trim() === '') {
      throw new ChatValidationError('Message content cannot be empty.', 'INVALID_CONTENT');
    }
    assertNoSecretText(input.content, 'Message content');

    const now = this.nextTimestamp();
    const record: ChatMessageDTO = {
      id: crypto.randomUUID(),
      conversationId: conversation.id,
      userId: validUserId,
      role,
      content: input.content,
      languageHint,
      provider: input.provider?.trim().slice(0, 32) || null,
      toolTraces: sanitizeJsonForPersistence(
        Array.isArray(input.toolTraces) ? input.toolTraces : []
      ) as ToolTraceEntry[],
      metadata: sanitizeJsonForPersistence(
        input.metadata && typeof input.metadata === 'object' ? input.metadata : {}
      ) as Record<string, unknown>,
      createdAt: now,
    };

    this.messages.set(record.id, record);
    this.conversations.set(conversation.id, { ...conversation, updatedAt: now });
    return structuredClone(record);
  }

  async listMessages(userId: string, conversationId: string): Promise<ChatMessageDTO[]> {
    const validUserId = assertValidUuid(userId, 'userId');
    const conversation = this.requireOwnedConversation(validUserId, conversationId);

    return Array.from(this.messages.values())
      .filter((m) => m.conversationId === conversation.id && m.userId === validUserId)
      .sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
      )
      .map((m) => structuredClone(m));
  }

  private findMemoryByUniqueKey(
    userId: string,
    category: string,
    key: string
  ): UserPreferenceMemoryDTO | undefined {
    for (const mem of this.memories.values()) {
      if (mem.userId === userId && mem.category === category && mem.key === key) {
        return mem;
      }
    }
    return undefined;
  }

  async createMemory(
    userId: string,
    input: CreateMemoryInput
  ): Promise<UserPreferenceMemoryDTO> {
    const validUserId = assertValidUuid(userId, 'userId');
    const category = normalizeMemoryCategory(input.category);
    const key = normalizeMemoryKey(input.key);
    const value = normalizeMemoryValue(input.value);
    const source = normalizeMemorySource(input.source);
    const confidence = normalizeMemoryConfidence(input.confidence);

    if (this.findMemoryByUniqueKey(validUserId, category, key)) {
      throw new ChatConflictError(
        `A preference memory for (${category}, ${key}) already exists for this user.`,
        'MEMORY_DUPLICATE'
      );
    }

    const now = this.nextTimestamp();
    const record: UserPreferenceMemoryDTO = {
      id: crypto.randomUUID(),
      userId: validUserId,
      category,
      key,
      value,
      source,
      confidence,
      createdAt: now,
      updatedAt: now,
    };
    this.memories.set(record.id, record);
    return { ...record };
  }

  async upsertMemory(
    userId: string,
    input: CreateMemoryInput
  ): Promise<UserPreferenceMemoryDTO> {
    const validUserId = assertValidUuid(userId, 'userId');
    const category = normalizeMemoryCategory(input.category);
    const key = normalizeMemoryKey(input.key);
    const value = normalizeMemoryValue(input.value);
    const source = normalizeMemorySource(input.source);
    const confidence = normalizeMemoryConfidence(input.confidence);

    const existing = this.findMemoryByUniqueKey(validUserId, category, key);
    if (!existing) {
      return this.createMemory(validUserId, { category, key, value, source, confidence });
    }

    if (existing.source === 'explicit_user' && source === 'inferred') {
      return { ...existing };
    }

    const updated: UserPreferenceMemoryDTO = {
      ...existing,
      value,
      source,
      confidence,
      updatedAt: this.nextTimestamp(),
    };
    this.memories.set(updated.id, updated);
    return { ...updated };
  }

  async listMemories(userId: string): Promise<UserPreferenceMemoryDTO[]> {
    const validUserId = assertValidUuid(userId, 'userId');
    return Array.from(this.memories.values())
      .filter((m) => m.userId === validUserId)
      .sort(
        (a, b) => a.category.localeCompare(b.category) || a.key.localeCompare(b.key)
      )
      .map((m) => ({ ...m }));
  }

  async getMemory(userId: string, memoryId: string): Promise<UserPreferenceMemoryDTO> {
    const validUserId = assertValidUuid(userId, 'userId');
    return { ...this.requireOwnedMemory(validUserId, memoryId) };
  }

  async updateMemory(
    userId: string,
    memoryId: string,
    input: UpdateMemoryInput
  ): Promise<UserPreferenceMemoryDTO> {
    const validUserId = assertValidUuid(userId, 'userId');
    const existing = this.requireOwnedMemory(validUserId, memoryId);

    if (existing.source === 'explicit_user' && input.source === 'inferred') {
      throw new ChatConflictError(
        'Inferred preference cannot overwrite an explicit user preference.',
        'EXPLICIT_MEMORY_PROTECTED'
      );
    }

    const updated: UserPreferenceMemoryDTO = {
      ...existing,
      value: input.value !== undefined ? normalizeMemoryValue(input.value) : existing.value,
      source:
        input.source !== undefined ? normalizeMemorySource(input.source) : existing.source,
      confidence:
        input.confidence !== undefined
          ? normalizeMemoryConfidence(input.confidence)
          : existing.confidence,
      updatedAt: this.nextTimestamp(),
    };
    this.memories.set(updated.id, updated);
    return { ...updated };
  }

  async deleteMemory(userId: string, memoryId: string): Promise<void> {
    const validUserId = assertValidUuid(userId, 'userId');
    const existing = this.requireOwnedMemory(validUserId, memoryId);
    this.memories.delete(existing.id);
  }
}
