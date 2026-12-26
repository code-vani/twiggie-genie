export const CONVERSATION_MODES = ['llm', 'basic'] as const;
export type ConversationMode = (typeof CONVERSATION_MODES)[number];

export const CHAT_MESSAGE_ROLES = ['user', 'assistant', 'system_note'] as const;
export type ChatMessageRole = (typeof CHAT_MESSAGE_ROLES)[number];

export const CHAT_LANGUAGE_HINTS = ['en', 'hi', 'hinglish'] as const;
export type ChatLanguageHint = (typeof CHAT_LANGUAGE_HINTS)[number];

/**
 * Soft conversational preference memory categories.
 * Hard safety fields (`diet` and `allergens`) live exclusively in `user_profiles`
 * and must NEVER be mutated by preference memories.
 */
export const PREFERENCE_MEMORY_CATEGORIES = [
  'cuisine',
  'spice',
  'dish_like',
  'dish_avoid',
  'budget_habit',
  'delivery_note',
  'language',
] as const;
export type PreferenceMemoryCategory = (typeof PREFERENCE_MEMORY_CATEGORIES)[number];

export const PREFERENCE_MEMORY_SOURCES = ['explicit_user', 'inferred'] as const;
export type PreferenceMemorySource = (typeof PREFERENCE_MEMORY_SOURCES)[number];

export interface ToolTraceEntry {
  callId: string;
  toolName: string;
  ok: boolean;
  durationMs?: number;
  inputSummary?: Record<string, unknown>;
  resultSummary?: Record<string, unknown>;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface ConversationDTO {
  id: string;
  userId: string;
  title: string;
  activeRestaurantId: string | null;
  lastPreviewConfirmationId: string | null;
  mode: ConversationMode;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessageDTO {
  id: string;
  conversationId: string;
  userId: string;
  role: ChatMessageRole;
  content: string;
  languageHint: ChatLanguageHint | null;
  provider: string | null;
  toolTraces: ToolTraceEntry[];
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface UserPreferenceMemoryDTO {
  id: string;
  userId: string;
  category: PreferenceMemoryCategory;
  key: string;
  value: string;
  source: PreferenceMemorySource;
  confidence: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateConversationInput {
  title?: string;
  activeRestaurantId?: string | null;
  mode?: ConversationMode;
}

export interface UpdateConversationInput {
  title?: string;
  activeRestaurantId?: string | null;
  lastPreviewConfirmationId?: string | null;
  mode?: ConversationMode;
}

export interface AppendChatMessageInput {
  conversationId: string;
  role: ChatMessageRole;
  content: string;
  languageHint?: ChatLanguageHint | null;
  provider?: string | null;
  toolTraces?: ToolTraceEntry[];
  metadata?: Record<string, unknown>;
}

export interface CreateMemoryInput {
  category: PreferenceMemoryCategory;
  key: string;
  value: string;
  source: PreferenceMemorySource;
  confidence: number;
}

export interface UpdateMemoryInput {
  value?: string;
  source?: PreferenceMemorySource;
  confidence?: number;
}
