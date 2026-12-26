import type {
  ChatLanguageHint,
  ConversationMode,
  ToolTraceEntry,
  UserPreferenceMemoryDTO,
} from './chat.ts';
import type {
  CartDTO,
  OrderDTO,
  OrderPreviewResponse,
} from './commerce.ts';
import type { TurnContextualInfo } from './context.ts';

export const AGENT_SSE_EVENT_TYPES = [
  'conversation',
  'mode',
  'delta',
  'delta_reset',
  'tool_start',
  'tool_result',
  'cart',
  'preview',
  'order',
  'clarification',
  'error',
  'done',
] as const;

export type AgentSseEventType = (typeof AGENT_SSE_EVENT_TYPES)[number];

export interface AgentConversationEventData {
  conversationId: string;
  title: string;
  mode: ConversationMode;
  activeRestaurantId: string | null;
  lastPreviewConfirmationId: string | null;
  languageHint: ChatLanguageHint;
  context?: TurnContextualInfo;
}

export interface AgentModeEventData {
  mode: ConversationMode;
  provider: string;
  fallbackUsed: boolean;
  reason?: string;
}

export interface AgentDeltaEventData {
  text: string;
}

export interface AgentDeltaResetEventData {
  reason: string;
}

export interface AgentToolStartEventData {
  callId: string;
  toolName: string;
  inputSummary: Record<string, unknown>;
}

export interface AgentToolResultEventData {
  trace: ToolTraceEntry;
}

export interface AgentCartEventData {
  cart: CartDTO;
}

export interface AgentPreviewEventData {
  preview: OrderPreviewResponse;
}

export interface AgentOrderEventData {
  order: OrderDTO;
}

export interface AgentClarificationEventData {
  message: string;
  options?: string[];
  language: ChatLanguageHint;
}

export interface AgentErrorEventData {
  code: string;
  message: string;
  retryable?: boolean;
}

export interface AgentDoneEventData {
  conversationId: string;
  userMessageId: string;
  assistantMessageId: string;
  mode: ConversationMode;
  provider: string;
  fallbackUsed: boolean;
  toolCount: number;
  activeRestaurantId: string | null;
  lastPreviewConfirmationId: string | null;
  memoryUpdates: UserPreferenceMemoryDTO[];
}

export type AgentSseEvent =
  | { type: 'conversation'; data: AgentConversationEventData }
  | { type: 'mode'; data: AgentModeEventData }
  | { type: 'delta'; data: AgentDeltaEventData }
  | { type: 'delta_reset'; data: AgentDeltaResetEventData }
  | { type: 'tool_start'; data: AgentToolStartEventData }
  | { type: 'tool_result'; data: AgentToolResultEventData }
  | { type: 'cart'; data: AgentCartEventData }
  | { type: 'preview'; data: AgentPreviewEventData }
  | { type: 'order'; data: AgentOrderEventData }
  | { type: 'clarification'; data: AgentClarificationEventData }
  | { type: 'error'; data: AgentErrorEventData }
  | { type: 'done'; data: AgentDoneEventData };

export interface ChatStreamRequestPayload {
  conversationId?: string;
  message: string;
  mode?: ConversationMode;
  activeRestaurantId?: string | null;
}

export interface LlmConfigSummary {
  provider: 'gemini' | 'basic';
  model: string;
  timeoutMs: number;
  apiKeyConfigured: boolean;
}
