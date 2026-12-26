import type { AgentSseEvent } from '../../shared/types/agent.ts';
import type { UserProfileDTO } from '../../shared/types/auth.ts';
import type {
  ChatLanguageHint,
  ChatMessageRole,
  ConversationDTO,
  ConversationMode,
  CreateMemoryInput,
  ToolTraceEntry,
  UserPreferenceMemoryDTO,
} from '../../shared/types/chat.ts';
import type { TurnContextualInfo } from '../../shared/types/context.ts';
import type { GroupOrderSessionDTO } from '../../shared/types/groupOrder.ts';
import type { ConversationalConstraints } from '../../shared/types/policy.ts';

/**
 * Exact subset of MCP tools that an autonomous agent turn may execute.
 * `place_order` is intentionally EXCLUDED from autonomous execution; users must
 * place orders explicitly via POST /api/orders/place after reviewing the Safety Receipt.
 */
export const AGENT_EXECUTABLE_TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'track_order',
  'cancel_order',
] as const;

export type AgentExecutableToolName = (typeof AGENT_EXECUTABLE_TOOL_NAMES)[number];

export const MAX_AGENT_TOOL_ROUNDS = 6;
export const DEFAULT_LLM_TIMEOUT_MS = 60_000;
export const DEFAULT_MCP_TOOL_TIMEOUT_MS = 10_000;
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

/**
 * Per-conversation tightening-only constraint ledger derived from persisted
 * conversation messages and cart state. Strictly distinguishes per-dish
 * `maxPrice` from cart-wide `maxTotal`.
 */
export interface ConversationConstraintLedger {
  maxTotal: number | null;
  maxPrice: number | null;
  maxEtaMinutes: number | null;
  excludeAllergens: string[];
  declaredAllergies: string[];
  strictDiet: 'jain' | 'veg' | 'eggetarian' | null;
}

export type AgentIntentType =
  | 'greeting'
  | 'help'
  | 'search'
  | 'menu'
  | 'add_to_cart'
  | 'remove_from_cart'
  | 'view_cart'
  | 'preview_order'
  | 'place_order_request'
  | 'track_order'
  | 'cancel_order'
  | 'memory_preference'
  | 'ambiguous'
  | 'chat';

export interface ExtractedIntent {
  intent: AgentIntentType;
  language: ChatLanguageHint;
  query: string | null;
  restaurantName: string | null;
  cuisine: string | null;
  city: string | null;
  restaurantId: string | null;
  dishId: string | null;
  orderId: string | null;
  quantity: number | null;
  /** Per-dish maximum price filter (never copied into cart maxTotal). */
  maxPrice: number | null;
  /** Explicit cart-wide spend cap (persisted as tighteningConstraints.maxTotal). */
  explicitCartBudget: number | null;
  /** True only when the user explicitly requests clearing conversational filters. */
  explicitConstraintReset: boolean;
  /** True when user says "make it cheaper" / "cheaper options" without a new number. */
  wantsCheaper: boolean;
  /** True when user refers generically to "that dish" / "place it" etc. */
  refersToRecentItem: boolean;
  minRating: number | null;
  openOnly: boolean;
  mentionedDiet: 'veg' | 'jain' | 'eggetarian' | 'nonveg' | null;
  dietConflictWithProfile: boolean;
  dietConflictMessage: string | null;
  stricterDietRequested: 'veg' | 'jain' | 'eggetarian' | null;
  tighteningConstraints: ConversationalConstraints;
  declaredAllergies: string[];
  temporaryAllergens: string[];
  unknownAllergens: string[];
  explicitMemories: CreateMemoryInput[];
  memoryIgnoredReason: string | null;
  isAmbiguous: boolean;
  ambiguityReason: string | null;
  cancelNote: string | null;
}

export interface AgentToolJsonSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface AgentToolDeclaration {
  name: AgentExecutableToolName;
  description: string;
  parameters: AgentToolJsonSchema;
}

export interface AgentHistoryEntry {
  role: ChatMessageRole;
  content: string;
}

export interface AgentContext {
  userId: string;
  profile: UserProfileDTO;
  conversation: ConversationDTO;
  history: AgentHistoryEntry[];
  memories: UserPreferenceMemoryDTO[];
  userMessage: string;
  extracted: ExtractedIntent;
  applicationConstraints: ConversationalConstraints;
  constraintLedger: ConversationConstraintLedger;
  activeRestaurantId: string | null;
  lastPreviewConfirmationId: string | null;
  contextualInfo?: TurnContextualInfo;
  activeGroupSummary?: GroupOrderSessionDTO | null;
}

export interface AgentToolCallRequest {
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
}

export interface AgentToolExecutionOutcome {
  ok: boolean;
  callId: string;
  toolName: string;
  data: Record<string, unknown> | null;
  errorCode: string | null;
  errorMessage: string | null;
  durationMs: number;
  trace: ToolTraceEntry;
}

export interface AgentProviderRunParams {
  context: AgentContext;
  tools: readonly AgentToolDeclaration[];
  executeTool: (request: AgentToolCallRequest) => Promise<AgentToolExecutionOutcome>;
  emitEvent: (event: AgentSseEvent) => void;
  maxToolRounds: number;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface AgentProviderResult {
  provider: string;
  mode: ConversationMode;
  text: string;
  toolTraces: ToolTraceEntry[];
  clarification?: {
    message: string;
    options?: string[];
  };
  updatedActiveRestaurantId?: string | null;
  updatedLastPreviewConfirmationId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AgentModelProvider {
  readonly id: string;
  readonly mode: ConversationMode;
  runTurn(params: AgentProviderRunParams): Promise<AgentProviderResult>;
}

export class AgentError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly retryable: boolean;

  constructor(
    code: string,
    message: string,
    options: { statusCode?: number; retryable?: boolean; cause?: unknown } = {}
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AgentError';
    this.code = code;
    this.statusCode = options.statusCode ?? 500;
    this.retryable = options.retryable ?? false;
  }
}

export class AgentProviderUnavailableError extends AgentError {
  constructor(code: string, message: string, options: { statusCode?: number; retryable?: boolean; cause?: unknown } = {}) {
    super(code, message, {
      statusCode: options.statusCode ?? 503,
      retryable: options.retryable ?? true,
      cause: options.cause,
    });
    this.name = 'AgentProviderUnavailableError';
  }
}

export class AgentAbortedError extends AgentError {
  constructor(message: string = 'Request cancelled by client.') {
    super('CLIENT_ABORTED', message, { statusCode: 499, retryable: false });
    this.name = 'AgentAbortedError';
  }
}

/**
 * Tool declarations shared with GeminiProvider (lowercase JSON Schema types).
 * Note: `place_order`, `user_id`, `diet`, `exclude_allergens`, `max_total`,
 * `max_eta`, `constraints`, and `reset_constraints` are NEVER exposed to the LLM.
 */
export const AGENT_TOOL_DECLARATIONS: readonly AgentToolDeclaration[] = [
  {
    name: 'search_restaurants',
    description:
      'Search open restaurants and matching dishes filtered strictly by the authenticated user city, diet, allergen profile, and server-side safety policy.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional dish or restaurant name search text (fuzzy matching supported).',
        },
        cuisine: {
          type: 'string',
          description: 'Optional cuisine filter (e.g., North Indian, South Indian, Chinese, Italian, Mughlai, Biryani).',
        },
        city: {
          type: 'string',
          description: 'Optional supported city (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune). Defaults to user profile city.',
        },
        max_price: {
          type: 'number',
          description: 'Optional maximum dish price in INR.',
        },
        min_rating: {
          type: 'number',
          description: 'Optional minimum restaurant rating from 0 to 5.',
        },
        open_only: {
          type: 'boolean',
          description: 'When true (default), return only currently open restaurants.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_menu',
    description:
      'Fetch a restaurant menu with deterministic diet, allergen, and open-status eligibility annotations.',
    parameters: {
      type: 'object',
      properties: {
        restaurant_id: {
          type: 'string',
          description: 'Restaurant ID (e.g., R001).',
        },
      },
      required: ['restaurant_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_to_cart',
    description:
      'Add, update, or remove a dish in the authenticated user cart. Setting mode="set" with quantity=0 removes the item. Always invalidates existing order confirmations.',
    parameters: {
      type: 'object',
      properties: {
        dish_id: {
          type: 'string',
          description: 'Dish ID to add, update, or remove (e.g., D0001).',
        },
        quantity: {
          type: 'integer',
          description: 'Quantity between 1 and 20, or 0 only when mode="set" to remove the item.',
        },
        mode: {
          type: 'string',
          enum: ['add', 'set'],
          description: '"add" increments current quantity; "set" replaces quantity (0 removes item).',
        },
        replace_cart: {
          type: 'boolean',
          description: 'Set true only when the user explicitly wants to replace items from a different restaurant.',
        },
      },
      required: ['dish_id', 'quantity'],
      additionalProperties: false,
    },
  },
  {
    name: 'view_cart',
    description:
      'Return the authenticated user current cart, line items, subtotal, ETA estimate, and active persisted constraints.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'preview_order',
    description:
      'Revalidate the current cart against live policy and catalog data, issue a single-use 5-minute confirmation_id, and return the Safety Receipt. Never places an order.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'track_order',
    description:
      'Fetch order details, immutable item snapshots, Safety Receipt, and status history for an order owned by the authenticated user.',
    parameters: {
      type: 'object',
      properties: {
        order_id: {
          type: 'string',
          description: 'UUID of the authenticated user order to inspect.',
        },
      },
      required: ['order_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'cancel_order',
    description:
      'Cancel an order owned by the authenticated user if it is still in PLACED or ACCEPTED status.',
    parameters: {
      type: 'object',
      properties: {
        order_id: {
          type: 'string',
          description: 'UUID of the authenticated user order to cancel.',
        },
        note: {
          type: 'string',
          description: 'Optional short cancellation reason.',
        },
      },
      required: ['order_id'],
      additionalProperties: false,
    },
  },
];
