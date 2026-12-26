import { and, asc, desc, eq, ne } from 'drizzle-orm';
import type { TwiggyDatabase } from '../../database/connection.ts';
import {
  chatMessages,
  conversations,
  userPreferenceMemories,
  type ChatMessageRow,
  type ConversationRow,
  type UserPreferenceMemoryRow,
} from '../../database/schema.ts';
import {
  CHAT_LANGUAGE_HINTS,
  CHAT_MESSAGE_ROLES,
  CONVERSATION_MODES,
  PREFERENCE_MEMORY_CATEGORIES,
  PREFERENCE_MEMORY_SOURCES,
  type AppendChatMessageInput,
  type ChatLanguageHint,
  type ChatMessageDTO,
  type ChatMessageRole,
  type ConversationDTO,
  type ConversationMode,
  type CreateConversationInput,
  type CreateMemoryInput,
  type PreferenceMemoryCategory,
  type PreferenceMemorySource,
  type ToolTraceEntry,
  type UpdateConversationInput,
  type UpdateMemoryInput,
  type UserPreferenceMemoryDTO,
} from '../../shared/types/chat.ts';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MODE_SET = new Set<string>(CONVERSATION_MODES);
const ROLE_SET = new Set<string>(CHAT_MESSAGE_ROLES);
const LANGUAGE_HINT_SET = new Set<string>(CHAT_LANGUAGE_HINTS);
const CATEGORY_SET = new Set<string>(PREFERENCE_MEMORY_CATEGORIES);
const SOURCE_SET = new Set<string>(PREFERENCE_MEMORY_SOURCES);

const FORBIDDEN_SECRET_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'authorization',
  'bearer',
  'token',
  'rawtoken',
  'raw_token',
  'apikey',
  'api_key',
  'gemini_api_key',
  'database_url',
  'databaseurl',
  'cookie',
  'set-cookie',
]);

const BEARER_CANDIDATE_GLOBAL_REGEX =
  /\b[Bb][Ee][Aa][Rr][Ee][Rr]\s+([A-Za-z0-9._\-+=\/]{10,})/g;

const NON_BEARER_SECRET_GLOBAL_PATTERNS: readonly RegExp[] = [
  /postgres(?:ql)?:\/\/[^\s'"]+/gi,
  /\bAIza[0-9A-Za-z_\-]{20,}/g,
  /\bsk-[0-9A-Za-z_\-]{20,}/g,
  /\btg_[0-9A-Za-z_\-]{16,}/g,
];

function isLikelyBearerToken(token: string): boolean {
  // Digits or token punctuation (JWT dots, underscores, dashes, base64 +/=)
  if (/[0-9._\-+=\/]/.test(token)) return true;
  // Mixed case within a single contiguous token (common in opaque API/session tokens)
  if (/[a-z]/.test(token) && /[A-Z]/.test(token)) return true;
  // Very long contiguous alphabetic string (>= 20 chars)
  return token.length >= 20;
}

function containsSecretPattern(text: string): boolean {
  const bearerRegex = new RegExp(
    BEARER_CANDIDATE_GLOBAL_REGEX.source,
    BEARER_CANDIDATE_GLOBAL_REGEX.flags
  );
  let match: RegExpExecArray | null;
  while ((match = bearerRegex.exec(text)) !== null) {
    if (isLikelyBearerToken(match[1])) {
      return true;
    }
  }
  for (const pattern of NON_BEARER_SECRET_GLOBAL_PATTERNS) {
    const fresh = new RegExp(pattern.source, pattern.flags);
    if (fresh.test(text)) {
      return true;
    }
  }
  return false;
}

function redactSecretPatterns(text: string): string {
  let sanitized = text.replace(
    new RegExp(BEARER_CANDIDATE_GLOBAL_REGEX.source, BEARER_CANDIDATE_GLOBAL_REGEX.flags),
    (fullMatch, token: string) => (isLikelyBearerToken(token) ? '[REDACTED]' : fullMatch)
  );
  for (const pattern of NON_BEARER_SECRET_GLOBAL_PATTERNS) {
    sanitized = sanitized.replace(new RegExp(pattern.source, pattern.flags), '[REDACTED]');
  }
  return sanitized;
}

export class ChatStoreError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'ChatStoreError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class ChatValidationError extends ChatStoreError {
  constructor(message: string, code: string = 'CHAT_VALIDATION_ERROR') {
    super(400, code, message);
    this.name = 'ChatValidationError';
  }
}

export class ChatNotFoundError extends ChatStoreError {
  constructor(message: string, code: string = 'CHAT_NOT_FOUND') {
    super(404, code, message);
    this.name = 'ChatNotFoundError';
  }
}

export class ChatForbiddenError extends ChatStoreError {
  constructor(message: string, code: string = 'CHAT_FORBIDDEN') {
    super(403, code, message);
    this.name = 'ChatForbiddenError';
  }
}

export class ChatConflictError extends ChatStoreError {
  constructor(message: string, code: string = 'CHAT_CONFLICT') {
    super(409, code, message);
    this.name = 'ChatConflictError';
  }
}

export interface ChatStore {
  createConversation(userId: string, input?: CreateConversationInput): Promise<ConversationDTO>;
  listConversations(userId: string): Promise<ConversationDTO[]>;
  getConversation(userId: string, conversationId: string): Promise<ConversationDTO>;
  updateConversation(
    userId: string,
    conversationId: string,
    input: UpdateConversationInput
  ): Promise<ConversationDTO>;
  deleteConversation(userId: string, conversationId: string): Promise<void>;

  appendMessage(userId: string, input: AppendChatMessageInput): Promise<ChatMessageDTO>;
  listMessages(userId: string, conversationId: string): Promise<ChatMessageDTO[]>;

  createMemory(userId: string, input: CreateMemoryInput): Promise<UserPreferenceMemoryDTO>;
  upsertMemory(userId: string, input: CreateMemoryInput): Promise<UserPreferenceMemoryDTO>;
  listMemories(userId: string): Promise<UserPreferenceMemoryDTO[]>;
  getMemory(userId: string, memoryId: string): Promise<UserPreferenceMemoryDTO>;
  updateMemory(
    userId: string,
    memoryId: string,
    input: UpdateMemoryInput
  ): Promise<UserPreferenceMemoryDTO>;
  deleteMemory(userId: string, memoryId: string): Promise<void>;
}

export function assertValidUuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new ChatValidationError(`Invalid ${label} format.`, 'INVALID_UUID');
  }
  return value.trim().toLowerCase();
}

export function assertNoSecretText(text: string, label: string): void {
  if (containsSecretPattern(text)) {
    throw new ChatValidationError(
      `${label} cannot contain credentials, tokens, or connection strings.`,
      'SECRET_DATA_FORBIDDEN'
    );
  }
}

export function sanitizeJsonForPersistence(value: unknown, depth: number = 0): unknown {
  if (depth > 8) {
    return '[Truncated]';
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return redactSecretPatterns(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonForPersistence(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_SECRET_KEYS.has(k.toLowerCase())) {
        continue;
      }
      out[k] = sanitizeJsonForPersistence(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

export function normalizeConversationTitle(raw: string | undefined): string {
  if (raw === undefined) {
    return 'New Conversation';
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new ChatValidationError('Conversation title cannot be empty.');
  }
  if (trimmed.length > 120) {
    throw new ChatValidationError('Conversation title cannot exceed 120 characters.');
  }
  assertNoSecretText(trimmed, 'Conversation title');
  return trimmed;
}

export function normalizeConversationMode(raw: string | undefined): ConversationMode {
  if (raw === undefined) {
    return 'llm';
  }
  if (!MODE_SET.has(raw)) {
    throw new ChatValidationError(
      `Invalid conversation mode "${raw}". Expected one of: ${CONVERSATION_MODES.join(', ')}.`,
      'INVALID_MODE'
    );
  }
  return raw as ConversationMode;
}

export function normalizeActiveRestaurantId(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new ChatValidationError(
      'activeRestaurantId must be a string or null.',
      'INVALID_RESTAURANT_ID'
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > 16) {
    throw new ChatValidationError(
      'activeRestaurantId cannot exceed 16 characters.',
      'INVALID_RESTAURANT_ID'
    );
  }
  assertNoSecretText(trimmed, 'activeRestaurantId');
  return trimmed;
}

export function normalizePreviewConfirmationId(
  raw: string | null | undefined
): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new ChatValidationError(
      'lastPreviewConfirmationId must be a string or null.',
      'INVALID_CONFIRMATION_ID'
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > 64) {
    throw new ChatValidationError(
      'lastPreviewConfirmationId cannot exceed 64 characters.',
      'INVALID_CONFIRMATION_ID'
    );
  }
  assertNoSecretText(trimmed, 'lastPreviewConfirmationId');
  return trimmed;
}

export function normalizeMessageRole(raw: string): ChatMessageRole {
  if (!ROLE_SET.has(raw)) {
    throw new ChatValidationError(
      `Invalid message role "${raw}". Expected one of: ${CHAT_MESSAGE_ROLES.join(', ')}.`,
      'INVALID_ROLE'
    );
  }
  return raw as ChatMessageRole;
}

export function normalizeLanguageHint(
  raw: string | null | undefined
): ChatLanguageHint | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (!LANGUAGE_HINT_SET.has(raw)) {
    throw new ChatValidationError(
      `Invalid language hint "${raw}". Expected one of: ${CHAT_LANGUAGE_HINTS.join(', ')}.`,
      'INVALID_LANGUAGE_HINT'
    );
  }
  return raw as ChatLanguageHint;
}

export function normalizeMemoryCategory(raw: string): PreferenceMemoryCategory {
  if (!CATEGORY_SET.has(raw)) {
    throw new ChatValidationError(
      `Invalid memory category "${raw}". Hard diet/allergen profile rules cannot be stored as preference memories.`,
      'INVALID_MEMORY_CATEGORY'
    );
  }
  return raw as PreferenceMemoryCategory;
}

export function normalizeMemorySource(raw: string): PreferenceMemorySource {
  if (!SOURCE_SET.has(raw)) {
    throw new ChatValidationError(
      `Invalid memory source "${raw}". Expected one of: ${PREFERENCE_MEMORY_SOURCES.join(', ')}.`,
      'INVALID_MEMORY_SOURCE'
    );
  }
  return raw as PreferenceMemorySource;
}

export function normalizeMemoryConfidence(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 1) {
    throw new ChatValidationError(
      'Memory confidence must be a finite number between 0 and 1.',
      'INVALID_CONFIDENCE'
    );
  }
  return Math.round(raw * 10000) / 10000;
}

export function normalizeMemoryKey(raw: string): string {
  if (typeof raw !== 'string') {
    throw new ChatValidationError('Memory key must be a string.', 'INVALID_MEMORY_KEY');
  }
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, '_');
  if (!normalized || normalized.length > 64) {
    throw new ChatValidationError(
      'Memory key must be between 1 and 64 characters.',
      'INVALID_MEMORY_KEY'
    );
  }
  assertNoSecretText(normalized, 'Memory key');
  return normalized;
}

export function normalizeMemoryValue(raw: string): string {
  if (typeof raw !== 'string') {
    throw new ChatValidationError('Memory value must be a string.', 'INVALID_MEMORY_VALUE');
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) {
    throw new ChatValidationError(
      'Memory value must be between 1 and 500 characters.',
      'INVALID_MEMORY_VALUE'
    );
  }
  assertNoSecretText(trimmed, 'Memory value');
  return trimmed;
}

function toConversationDTO(row: ConversationRow): ConversationDTO {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    activeRestaurantId: row.activeRestaurantId ?? null,
    lastPreviewConfirmationId: row.lastPreviewConfirmationId ?? null,
    mode: row.mode as ConversationMode,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toMessageDTO(row: ChatMessageRow): ChatMessageDTO {
  return {
    id: row.id,
    conversationId: row.conversationId,
    userId: row.userId,
    role: row.role as ChatMessageRole,
    content: row.content,
    languageHint: (row.languageHint as ChatLanguageHint | null) ?? null,
    provider: row.provider ?? null,
    toolTraces: Array.isArray(row.toolTraces) ? (row.toolTraces as ToolTraceEntry[]) : [],
    metadata:
      row.metadata && typeof row.metadata === 'object'
        ? (row.metadata as Record<string, unknown>)
        : {},
    createdAt: row.createdAt.toISOString(),
  };
}

function toMemoryDTO(row: UserPreferenceMemoryRow): UserPreferenceMemoryDTO {
  return {
    id: row.id,
    userId: row.userId,
    category: row.category as PreferenceMemoryCategory,
    key: row.key,
    value: row.value,
    source: row.source as PreferenceMemorySource,
    confidence: row.confidence,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  const causeCode = (error as { cause?: { code?: unknown } }).cause?.code;
  return code === '23505' || causeCode === '23505';
}

/**
 * Drizzle PostgreSQL implementation of Phase 4A persistence.
 * Strictly isolated from `user_profiles`: never reads or modifies diet/allergen profile columns.
 */
export function createDrizzleChatStore(getDb: () => TwiggyDatabase): ChatStore {
  async function requireOwnedConversation(
    db: TwiggyDatabase,
    userId: string,
    conversationId: string
  ): Promise<ConversationRow> {
    const validUserId = assertValidUuid(userId, 'userId');
    const validId = assertValidUuid(conversationId, 'conversationId');
    const [row] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, validId))
      .limit(1);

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

  async function requireOwnedMemory(
    db: TwiggyDatabase,
    userId: string,
    memoryId: string
  ): Promise<UserPreferenceMemoryRow> {
    const validUserId = assertValidUuid(userId, 'userId');
    const validId = assertValidUuid(memoryId, 'memoryId');
    const [row] = await db
      .select()
      .from(userPreferenceMemories)
      .where(eq(userPreferenceMemories.id, validId))
      .limit(1);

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

  return {
    async createConversation(userId, input = {}) {
      const validUserId = assertValidUuid(userId, 'userId');
      const title = normalizeConversationTitle(input.title);
      const mode = normalizeConversationMode(input.mode);
      const activeRestaurantId = normalizeActiveRestaurantId(input.activeRestaurantId);
      const now = new Date();

      const db = getDb();
      const [created] = await db
        .insert(conversations)
        .values({
          userId: validUserId,
          title,
          activeRestaurantId,
          mode,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      return toConversationDTO(created);
    },

    async listConversations(userId) {
      const validUserId = assertValidUuid(userId, 'userId');
      const db = getDb();
      const rows = await db
        .select()
        .from(conversations)
        .where(eq(conversations.userId, validUserId))
        .orderBy(desc(conversations.updatedAt));

      return rows.map(toConversationDTO);
    },

    async getConversation(userId, conversationId) {
      const validUserId = assertValidUuid(userId, 'userId');
      const db = getDb();
      const row = await requireOwnedConversation(db, validUserId, conversationId);
      return toConversationDTO(row);
    },

    async updateConversation(userId, conversationId, input) {
      const validUserId = assertValidUuid(userId, 'userId');
      const db = getDb();
      const current = await requireOwnedConversation(db, validUserId, conversationId);

      const updates: Partial<typeof conversations.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (input.title !== undefined) {
        updates.title = normalizeConversationTitle(input.title);
      }
      if (input.mode !== undefined) {
        updates.mode = normalizeConversationMode(input.mode);
      }
      if (input.activeRestaurantId !== undefined) {
        updates.activeRestaurantId = normalizeActiveRestaurantId(input.activeRestaurantId);
      }
      if (input.lastPreviewConfirmationId !== undefined) {
        updates.lastPreviewConfirmationId = normalizePreviewConfirmationId(
          input.lastPreviewConfirmationId
        );
      }

      const [updated] = await db
        .update(conversations)
        .set(updates)
        .where(and(eq(conversations.id, current.id), eq(conversations.userId, validUserId)))
        .returning();

      return toConversationDTO(updated);
    },

    async deleteConversation(userId, conversationId) {
      const validUserId = assertValidUuid(userId, 'userId');
      const db = getDb();
      const current = await requireOwnedConversation(db, validUserId, conversationId);
      // FK ON DELETE CASCADE removes associated chat_messages automatically.
      await db
        .delete(conversations)
        .where(and(eq(conversations.id, current.id), eq(conversations.userId, validUserId)));
    },

    async appendMessage(userId, input) {
      const validUserId = assertValidUuid(userId, 'userId');
      const role = normalizeMessageRole(input.role);
      const languageHint = normalizeLanguageHint(input.languageHint);
      if (typeof input.content !== 'string' || input.content.trim() === '') {
        throw new ChatValidationError('Message content cannot be empty.', 'INVALID_CONTENT');
      }
      assertNoSecretText(input.content, 'Message content');

      const sanitizedTraces = sanitizeJsonForPersistence(
        Array.isArray(input.toolTraces) ? input.toolTraces : []
      ) as unknown[];
      const sanitizedMetadata = sanitizeJsonForPersistence(
        input.metadata && typeof input.metadata === 'object' ? input.metadata : {}
      ) as Record<string, unknown>;
      const provider = input.provider?.trim().slice(0, 32) || null;
      const now = new Date();

      const db = getDb();
      return db.transaction(async (tx) => {
        const txDb = tx as unknown as TwiggyDatabase;
        const conversation = await requireOwnedConversation(
          txDb,
          validUserId,
          input.conversationId
        );

        const [created] = await tx
          .insert(chatMessages)
          .values({
            conversationId: conversation.id,
            userId: validUserId,
            role,
            content: input.content,
            languageHint,
            provider,
            toolTraces: sanitizedTraces,
            metadata: sanitizedMetadata,
            createdAt: now,
          })
          .returning();

        await tx
          .update(conversations)
          .set({ updatedAt: now })
          .where(
            and(eq(conversations.id, conversation.id), eq(conversations.userId, validUserId))
          );

        return toMessageDTO(created);
      });
    },

    async listMessages(userId, conversationId) {
      const validUserId = assertValidUuid(userId, 'userId');
      const db = getDb();
      const conversation = await requireOwnedConversation(db, validUserId, conversationId);

      const rows = await db
        .select()
        .from(chatMessages)
        .where(
          and(
            eq(chatMessages.conversationId, conversation.id),
            eq(chatMessages.userId, validUserId)
          )
        )
        .orderBy(asc(chatMessages.createdAt), asc(chatMessages.id));

      return rows.map(toMessageDTO);
    },

    async createMemory(userId, input) {
      const validUserId = assertValidUuid(userId, 'userId');
      const category = normalizeMemoryCategory(input.category);
      const key = normalizeMemoryKey(input.key);
      const value = normalizeMemoryValue(input.value);
      const source = normalizeMemorySource(input.source);
      const confidence = normalizeMemoryConfidence(input.confidence);
      const now = new Date();

      const db = getDb();
      try {
        const [created] = await db
          .insert(userPreferenceMemories)
          .values({
            userId: validUserId,
            category,
            key,
            value,
            source,
            confidence,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        return toMemoryDTO(created);
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ChatConflictError(
            `A preference memory for (${category}, ${key}) already exists for this user.`,
            'MEMORY_DUPLICATE'
          );
        }
        throw error;
      }
    },

    async upsertMemory(userId, input) {
      const validUserId = assertValidUuid(userId, 'userId');
      const category = normalizeMemoryCategory(input.category);
      const key = normalizeMemoryKey(input.key);
      const value = normalizeMemoryValue(input.value);
      const source = normalizeMemorySource(input.source);
      const confidence = normalizeMemoryConfidence(input.confidence);
      const now = new Date();

      const db = getDb();
      return db.transaction(async (tx) => {
        const insertValues = {
          userId: validUserId,
          category,
          key,
          value,
          source,
          confidence,
          createdAt: now,
          updatedAt: now,
        };

        if (source === 'inferred') {
          // Concurrency-safe conditional upsert enforced directly by PostgreSQL:
          // on unique (user_id, category, key) conflict, never overwrite explicit_user.
          const [upserted] = await tx
            .insert(userPreferenceMemories)
            .values(insertValues)
            .onConflictDoUpdate({
              target: [
                userPreferenceMemories.userId,
                userPreferenceMemories.category,
                userPreferenceMemories.key,
              ],
              set: {
                value,
                source,
                confidence,
                updatedAt: now,
              },
              setWhere: ne(userPreferenceMemories.source, 'explicit_user'),
            })
            .returning();

          if (upserted) {
            return toMemoryDTO(upserted);
          }

          // Conflict hit an explicit_user row; return the protected row untouched.
          const [existing] = await tx
            .select()
            .from(userPreferenceMemories)
            .where(
              and(
                eq(userPreferenceMemories.userId, validUserId),
                eq(userPreferenceMemories.category, category),
                eq(userPreferenceMemories.key, key)
              )
            )
            .limit(1);

          if (!existing) {
            throw new ChatConflictError(
              'Preference memory changed concurrently; please retry.',
              'MEMORY_CONCURRENT_MODIFICATION'
            );
          }
          return toMemoryDTO(existing);
        }

        // Explicit user preference always wins on conflict (including upgrading inferred rows).
        const [upserted] = await tx
          .insert(userPreferenceMemories)
          .values(insertValues)
          .onConflictDoUpdate({
            target: [
              userPreferenceMemories.userId,
              userPreferenceMemories.category,
              userPreferenceMemories.key,
            ],
            set: {
              value,
              source,
              confidence,
              updatedAt: now,
            },
          })
          .returning();

        return toMemoryDTO(upserted);
      });
    },

    async listMemories(userId) {
      const validUserId = assertValidUuid(userId, 'userId');
      const db = getDb();
      const rows = await db
        .select()
        .from(userPreferenceMemories)
        .where(eq(userPreferenceMemories.userId, validUserId))
        .orderBy(asc(userPreferenceMemories.category), asc(userPreferenceMemories.key));

      return rows.map(toMemoryDTO);
    },

    async getMemory(userId, memoryId) {
      const validUserId = assertValidUuid(userId, 'userId');
      const db = getDb();
      const row = await requireOwnedMemory(db, validUserId, memoryId);
      return toMemoryDTO(row);
    },

    async updateMemory(userId, memoryId, input) {
      const validUserId = assertValidUuid(userId, 'userId');
      const db = getDb();
      const existing = await requireOwnedMemory(db, validUserId, memoryId);

      // Inferred update may never silently overwrite an explicit user memory.
      if (existing.source === 'explicit_user' && input.source === 'inferred') {
        throw new ChatConflictError(
          'Inferred preference cannot overwrite an explicit user preference.',
          'EXPLICIT_MEMORY_PROTECTED'
        );
      }

      const updates: Partial<typeof userPreferenceMemories.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (input.value !== undefined) {
        updates.value = normalizeMemoryValue(input.value);
      }
      if (input.source !== undefined) {
        updates.source = normalizeMemorySource(input.source);
      }
      if (input.confidence !== undefined) {
        updates.confidence = normalizeMemoryConfidence(input.confidence);
      }

      const whereCondition =
        input.source === 'inferred'
          ? and(
              eq(userPreferenceMemories.id, existing.id),
              eq(userPreferenceMemories.userId, validUserId),
              ne(userPreferenceMemories.source, 'explicit_user')
            )
          : and(
              eq(userPreferenceMemories.id, existing.id),
              eq(userPreferenceMemories.userId, validUserId)
            );

      const [updated] = await db
        .update(userPreferenceMemories)
        .set(updates)
        .where(whereCondition)
        .returning();

      if (!updated) {
        throw new ChatConflictError(
          'Inferred preference cannot overwrite an explicit user preference.',
          'EXPLICIT_MEMORY_PROTECTED'
        );
      }

      return toMemoryDTO(updated);
    },

    async deleteMemory(userId, memoryId) {
      const validUserId = assertValidUuid(userId, 'userId');
      const db = getDb();
      const existing = await requireOwnedMemory(db, validUserId, memoryId);
      await db
        .delete(userPreferenceMemories)
        .where(
          and(
            eq(userPreferenceMemories.id, existing.id),
            eq(userPreferenceMemories.userId, validUserId)
          )
        );
    },
  };
}
