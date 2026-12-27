import type { AgentSseEvent } from '../../shared/types/agent.ts';
import type {
  ConversationMode,
  ToolTraceEntry,
  UserPreferenceMemoryDTO,
} from '../../shared/types/chat.ts';
import type { CartDTO, OrderDTO, OrderPreviewResponse } from '../../shared/types/commerce.ts';
import type { ConversationalConstraints } from '../../shared/types/policy.ts';
import type { AuthStore } from '../auth/store.ts';
import {
  assertNoSecretText,
  ChatStoreError,
  normalizeActiveRestaurantId,
  type ChatStore,
} from '../chat/store.ts';
import type { GroupOrderStore } from '../commerce/groupStore.ts';
import type { CommerceStore } from '../commerce/store.ts';
import {
  buildContextualRecommendationContext,
  toDiscoverySignals,
} from './contextualRecommendations.ts';
import {
  deriveConversationConstraintLedger,
  extractIntentAndConstraints,
} from './intentExtractor.ts';
import { createInProcessMcpBridge, summarizeToolInput } from './mcpClientBridge.ts';
import { createAgentProviderFactory } from './providerFactory.ts';
import {
  AGENT_TOOL_DECLARATIONS,
  AgentAbortedError,
  AgentError,
  DEFAULT_MCP_TOOL_TIMEOUT_MS,
  MAX_AGENT_TOOL_ROUNDS,
  type AgentContext,
  type AgentModelProvider,
  type AgentProviderResult,
  type AgentToolCallRequest,
  type AgentToolExecutionOutcome,
} from './types.ts';

const MUTATING_TOOLS: ReadonlySet<string> = new Set([
  'add_to_cart',
  'preview_order',
  'cancel_order',
]);

const SAFE_FALLBACK_MESSAGES: Readonly<Record<string, string>> = {
  LLM_API_KEY_MISSING: 'Primary AI assistant is not configured; using Basic Mode.',
  LLM_TIMEOUT: 'Primary AI assistant timed out; switched to Basic Mode.',
  LLM_RATE_LIMITED: 'Primary AI assistant is temporarily rate-limited; switched to Basic Mode.',
  LLM_AUTH_ERROR: 'Primary AI assistant credentials could not be verified; switched to Basic Mode.',
  LLM_MODEL_NOT_FOUND: 'Configured AI model is unavailable; switched to Basic Mode.',
  LLM_MALFORMED_TOOL_ARGS: 'Primary AI assistant returned invalid tool parameters; switched to Basic Mode.',
  LLM_STREAM_ERROR: 'Primary AI assistant stream encountered an error; switched to Basic Mode.',
  LLM_UPSTREAM_ERROR: 'Primary AI assistant encountered an upstream error; switched to Basic Mode.',
  LLM_FAILURE: 'Primary AI assistant encountered an unexpected error; switched to Basic Mode.',
};

function toSafeFallbackReason(error: unknown): { safeCode: string; safeReason: string } {
  const code = error instanceof AgentError ? error.code : 'LLM_FAILURE';
  const safeCode = code in SAFE_FALLBACK_MESSAGES ? code : 'LLM_FAILURE';
  return {
    safeCode,
    safeReason: SAFE_FALLBACK_MESSAGES[safeCode],
  };
}

export interface RunAgentTurnOptions {
  userId: string;
  message: string;
  conversationId?: string;
  mode?: ConversationMode;
  activeRestaurantId?: string | null;
  authStore: AuthStore;
  commerceStore: CommerceStore;
  groupOrderStore?: GroupOrderStore;
  chatStore: ChatStore;
  emitEvent: (event: AgentSseEvent) => void;
  signal: AbortSignal;
  /** Optional dependency injection overrides (used in tests). */
  agentProvider?: AgentModelProvider;
  basicModeProvider?: AgentModelProvider;
  maxToolRounds?: number;
  timeoutMs?: number;
  toolTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  weatherFetchFn?: typeof fetch;
  now?: Date;
}

export interface RunAgentTurnResult {
  conversationId: string;
  userMessageId: string;
  assistantMessageId: string;
  mode: ConversationMode;
  provider: string;
  fallbackUsed: boolean;
  toolTraces: ToolTraceEntry[];
  memoryUpdates: UserPreferenceMemoryDTO[];
  memoryPersistenceErrors?: number;
}

function buildConversationTitle(message: string): string {
  const clean = message.replace(/\s+/g, ' ').trim();
  if (!clean) return 'New Conversation';
  return clean.length > 72 ? `${clean.slice(0, 69)}...` : clean;
}

function describeCompletedMutation(
  toolName: string,
  outcome: AgentToolExecutionOutcome
): string {
  if (toolName === 'add_to_cart') {
    const cart = outcome.data?.cart as { itemCount?: number; subtotal?: number } | undefined;
    if (cart) {
      return `Updated your cart (${cart.itemCount ?? 0} item(s), subtotal ₹${cart.subtotal ?? 0}).`;
    }
    return 'Updated your cart.';
  }
  if (toolName === 'preview_order') {
    const confirmationId =
      typeof outcome.data?.confirmation_id === 'string'
        ? outcome.data.confirmation_id
        : null;
    return confirmationId
      ? `Prepared your Safety Receipt preview (confirmation ID: ${confirmationId}).`
      : 'Prepared your Safety Receipt preview.';
  }
  if (toolName === 'cancel_order') {
    const order = outcome.data?.order as { orderId?: string; status?: string } | undefined;
    return order?.orderId
      ? `Cancelled order ${order.orderId} (status: ${order.status ?? 'CANCELLED'}).`
      : 'Cancelled your order.';
  }
  return `Completed ${toolName}.`;
}

function emitDomainEventsForTool(
  toolName: string,
  outcome: AgentToolExecutionOutcome,
  emitEvent: (event: AgentSseEvent) => void
): void {
  if (!outcome.ok || !outcome.data) return;

  if ((toolName === 'add_to_cart' || toolName === 'view_cart') && outcome.data.cart) {
    emitEvent({
      type: 'cart',
      data: { cart: outcome.data.cart as CartDTO },
    });
  } else if (toolName === 'preview_order' && outcome.data.confirmation_id) {
    emitEvent({
      type: 'preview',
      data: { preview: outcome.data as unknown as OrderPreviewResponse },
    });
  } else if ((toolName === 'track_order' || toolName === 'cancel_order') && outcome.data.order) {
    emitEvent({
      type: 'order',
      data: { order: outcome.data.order as OrderDTO },
    });
  }
}

/**
 * Orchestrates a complete conversational turn:
 * 1. Validates inputs & ownership (never silently rewrites secrets in user text).
 * 2. Loads authenticated profile, history, cart constraints, and soft preference memories.
 * 3. Derives a deterministic tightening-only per-conversation constraint ledger (maxPrice ≠ maxTotal).
 * 4. Runs bounded LLM tool loop over an in-process MCP bridge (max 6 rounds).
 * 5. Falls back idempotently to Basic Mode (never replays completed mutations; emits delta_reset).
 * 6. Persists user/assistant/system_note messages, sanitized traces, and safe soft memories.
 */
export async function runAgentTurn(options: RunAgentTurnOptions): Promise<RunAgentTurnResult> {
  const {
    userId,
    message,
    authStore,
    commerceStore,
    chatStore,
    emitEvent,
    signal,
  } = options;

  if (signal.aborted) {
    throw new AgentAbortedError('Request aborted before starting agent turn.');
  }

  if (typeof message !== 'string' || message.trim().length === 0) {
    throw new AgentError('INVALID_MESSAGE', 'Message cannot be empty.', { statusCode: 400 });
  }
  if (message.length > 4000) {
    throw new AgentError('MESSAGE_TOO_LONG', 'Message cannot exceed 4000 characters.', {
      statusCode: 400,
    });
  }
  // Reject secret patterns explicitly before persisting or calling any model provider.
  assertNoSecretText(message, 'Message content');

  const trimmedMessage = message.trim();
  const normalizedRequestedRestaurantId =
    options.activeRestaurantId !== undefined
      ? normalizeActiveRestaurantId(options.activeRestaurantId)
      : undefined;

  const profile = await authStore.getProfile(userId);

  let conversation = options.conversationId
    ? await chatStore.getConversation(userId, options.conversationId)
    : await chatStore.createConversation(userId, {
        title: buildConversationTitle(trimmedMessage),
        mode: options.mode ?? 'llm',
        activeRestaurantId: normalizedRequestedRestaurantId ?? null,
      });

  const existingHistory = await chatStore.listMessages(userId, conversation.id);
  const existingMemories = await chatStore.listMemories(userId);

  const extracted = extractIntentAndConstraints(trimmedMessage, profile);

  let persistedCartConstraints: ConversationalConstraints | null = null;
  try {
    const cart = await commerceStore.getCart(userId);
    persistedCartConstraints = cart.constraints;
  } catch (error) {
    throw new AgentError('CART_FETCH_FAILED', 'Could not load active cart constraints from database.', {
      statusCode: 500,
      cause: error,
    });
  }

  const constraintLedger = deriveConversationConstraintLedger(
    existingHistory.map((m) => ({ role: m.role, content: m.content })),
    extracted,
    profile,
    persistedCartConstraints
  );

  if (extracted.explicitConstraintReset) {
    try {
      await commerceStore.resetCartConstraints(userId, constraintLedger.declaredAllergies);
    } catch {
      // Non-fatal if no cart exists
    }
  }

  const effectiveRestaurantId =
    normalizedRequestedRestaurantId !== undefined
      ? normalizedRequestedRestaurantId
      : conversation.activeRestaurantId;

  // Tightening-only constraints passed to trusted MCP server context (never from LLM tool args).
  // Strictly keeps per-dish `maxPrice` separate from cart-wide `maxTotal`.
  const applicationConstraints: ConversationalConstraints = {
    ...(constraintLedger.maxTotal !== null ? { maxTotal: constraintLedger.maxTotal } : {}),
    ...(constraintLedger.maxEtaMinutes !== null
      ? { maxEtaMinutes: constraintLedger.maxEtaMinutes }
      : {}),
    ...(constraintLedger.excludeAllergens.length > 0
      ? { excludeAllergens: [...constraintLedger.excludeAllergens] }
      : {}),
  };

  if (signal.aborted) {
    throw new AgentAbortedError('Request aborted before creating MCP bridge.');
  }

  // Persist user message before running model/tools.
  const userMessageRecord = await chatStore.appendMessage(userId, {
    conversationId: conversation.id,
    role: 'user',
    content: trimmedMessage,
    languageHint: extracted.language,
    provider: 'user',
    toolTraces: [],
    metadata: {
      intent: extracted.intent,
      dietConflictWithProfile: extracted.dietConflictWithProfile,
      explicitConstraintReset: extracted.explicitConstraintReset,
    },
  });

  const contextCity = extracted.city ?? profile.city;
  const useProfileCoords =
    contextCity.trim().toLowerCase() === profile.city.trim().toLowerCase();
  const contextualInfo = await buildContextualRecommendationContext({
    city: contextCity,
    lat: useProfileCoords ? profile.lat : undefined,
    lng: useProfileCoords ? profile.lng : undefined,
    now: options.now,
    fetchFn: options.weatherFetchFn,
    signal,
  });

  emitEvent({
    type: 'conversation',
    data: {
      conversationId: conversation.id,
      title: conversation.title,
      mode: conversation.mode,
      activeRestaurantId: effectiveRestaurantId ?? null,
      lastPreviewConfirmationId: conversation.lastPreviewConfirmationId ?? null,
      languageHint: extracted.language,
      context: contextualInfo,
    },
  });

  const factory = createAgentProviderFactory({
    env: options.env,
    overrideProvider: options.agentProvider,
    overrideBasicProvider: options.basicModeProvider,
  });

  const requestedMode: ConversationMode = options.mode ?? conversation.mode;
  const maxToolRounds = Math.min(
    Math.max(1, options.maxToolRounds ?? MAX_AGENT_TOOL_ROUNDS),
    MAX_AGENT_TOOL_ROUNDS
  );
  const timeoutMs = options.timeoutMs ?? factory.config.timeoutMs;
  const toolTimeoutMs = options.toolTimeoutMs ?? DEFAULT_MCP_TOOL_TIMEOUT_MS;

  let activeGroupSummary = null;
  if (options.groupOrderStore) {
    try {
      const groups = await options.groupOrderStore.listUserGroups(userId);
      const latestActive = groups.find((g) => g.status === 'OPEN' || g.status === 'PREVIEWED');
      if (latestActive) {
        activeGroupSummary = await options.groupOrderStore.getGroup(userId, latestActive.id);
      }
    } catch {
      activeGroupSummary = null;
    }
  }

  const context: AgentContext = {
    userId,
    profile,
    conversation,
    history: existingHistory.map((m) => ({ role: m.role, content: m.content })),
    memories: existingMemories,
    userMessage: trimmedMessage,
    extracted,
    applicationConstraints,
    constraintLedger,
    activeRestaurantId: effectiveRestaurantId ?? null,
    lastPreviewConfirmationId: conversation.lastPreviewConfirmationId ?? null,
    contextualInfo,
    activeGroupSummary,
  };

  // Re-check abort before creating the in-process MCP bridge.
  if (signal.aborted) {
    try {
      await chatStore.appendMessage(userId, {
        conversationId: conversation.id,
        role: 'system_note',
        content: 'Turn cancelled before tool execution started.',
        languageHint: extracted.language,
        provider: 'orchestrator',
        metadata: { aborted: true, mutatingToolCompleted: false },
      });
    } catch {
      // Do not mask abort with secondary persistence failure.
    }
    throw new AgentAbortedError('Request aborted before creating MCP bridge.');
  }

  const mcpBridge = await createInProcessMcpBridge({
    userId,
    commerceStore,
    applicationConstraints,
    applicationStrictDiet: constraintLedger.strictDiet,
    applicationContextualSignals: toDiscoverySignals(contextualInfo),
    signal,
    toolTimeoutMs,
  });

  const allTraces: ToolTraceEntry[] = [];
  let mutatingToolStarted = false;
  let mutatingToolCompleted = false;
  let mutatingToolUncertain = false;
  const completedMutationDescriptions: string[] = [];
  const uncertainMutationTools: string[] = [];
  let emittedDelta = false;
  let observedActiveRestaurantId: string | null | undefined;
  let observedPreviewConfirmationId: string | null | undefined;

  const trackedEmitEvent = (event: AgentSseEvent) => {
    if (event.type === 'delta') {
      emittedDelta = true;
    }
    emitEvent(event);
  };

  const executeTool = async (
    request: AgentToolCallRequest
  ): Promise<AgentToolExecutionOutcome> => {
    // Reuse exact same policy-key stripping & secret redaction as mcpClientBridge.
    const cleanInputSummary = summarizeToolInput(request.toolName, request.args ?? {});
    trackedEmitEvent({
      type: 'tool_start',
      data: {
        callId: request.callId,
        toolName: request.toolName,
        inputSummary: cleanInputSummary,
      },
    });
    const isMutating = MUTATING_TOOLS.has(request.toolName);
    if (isMutating) {
      mutatingToolStarted = true;
    }

    let outcome: AgentToolExecutionOutcome;
    try {
      outcome = await mcpBridge.executeTool(request);
    } catch (error) {
      if (isMutating) {
        mutatingToolUncertain = true;
        uncertainMutationTools.push(request.toolName);
      }
      throw error;
    }
    allTraces.push(outcome.trace);

    if (outcome.ok) {
      if (isMutating) {
        mutatingToolCompleted = true;
        completedMutationDescriptions.push(describeCompletedMutation(request.toolName, outcome));
      }
      if (request.toolName === 'get_menu') {
        const rest = outcome.data?.restaurant as { id?: string } | undefined;
        if (rest?.id) observedActiveRestaurantId = rest.id;
      } else if (request.toolName === 'add_to_cart') {
        const cart = outcome.data?.cart as { restaurant?: { id?: string } | null } | undefined;
        if (cart?.restaurant?.id) observedActiveRestaurantId = cart.restaurant.id;
        observedPreviewConfirmationId = null;
      } else if (request.toolName === 'preview_order') {
        if (typeof outcome.data?.confirmation_id === 'string') {
          observedPreviewConfirmationId = outcome.data.confirmation_id;
        }
      }
    } else if (
      isMutating &&
      (outcome.errorCode === 'TOOL_TIMEOUT' || outcome.errorCode === 'MCP_BRIDGE_ERROR')
    ) {
      mutatingToolUncertain = true;
      uncertainMutationTools.push(request.toolName);
    }

    trackedEmitEvent({
      type: 'tool_result',
      data: { trace: outcome.trace },
    });
    emitDomainEventsForTool(request.toolName, outcome, trackedEmitEvent);
    return outcome;
  };

  let providerResult: AgentProviderResult;
  let fallbackUsed = false;
  let fallbackReason: string | undefined;

  try {
    if (requestedMode === 'basic' || !factory.primaryProvider) {
      if (requestedMode === 'llm' && !factory.primaryProvider) {
        fallbackUsed = true;
        fallbackReason = SAFE_FALLBACK_MESSAGES.LLM_API_KEY_MISSING;
      }
      trackedEmitEvent({
        type: 'mode',
        data: {
          mode: 'basic',
          provider: factory.basicProvider.id,
          fallbackUsed,
          ...(fallbackReason ? { reason: fallbackReason } : {}),
        },
      });
      if (fallbackUsed && fallbackReason) {
        await chatStore.appendMessage(userId, {
          conversationId: conversation.id,
          role: 'system_note',
          content: `Switched to Basic Mode: ${fallbackReason}`,
          languageHint: extracted.language,
          provider: 'orchestrator',
          metadata: { fallbackUsed: true, reason: fallbackReason },
        });
      }
      providerResult = await factory.basicProvider.runTurn({
        context,
        tools: AGENT_TOOL_DECLARATIONS,
        executeTool,
        emitEvent: trackedEmitEvent,
        maxToolRounds,
        timeoutMs,
        signal,
      });
    } else {
      trackedEmitEvent({
        type: 'mode',
        data: {
          mode: 'llm',
          provider: factory.primaryProvider.id,
          fallbackUsed: false,
        },
      });

      try {
        providerResult = await factory.primaryProvider.runTurn({
          context,
          tools: AGENT_TOOL_DECLARATIONS,
          executeTool,
          emitEvent: trackedEmitEvent,
          maxToolRounds,
          timeoutMs,
          signal,
        });
      } catch (error) {
        if (error instanceof AgentAbortedError || signal.aborted) {
          throw new AgentAbortedError();
        }

        fallbackUsed = true;
        const { safeCode, safeReason } = toSafeFallbackReason(error);
        fallbackReason = safeReason;

        // If partial Gemini text was already streamed, reset it deterministically
        // so the client never mixes partial LLM text with fallback text.
        if (emittedDelta) {
          emitEvent({
            type: 'delta_reset',
            data: { reason: safeReason },
          });
        }

        emitEvent({
          type: 'mode',
          data: {
            mode: 'basic',
            provider: factory.basicProvider.id,
            fallbackUsed: true,
            reason: safeReason,
          },
        });

        if (mutatingToolCompleted || mutatingToolUncertain) {
          // Idempotent safety rule: NEVER re-run Basic Mode on the original user message
          // after a mutating tool (add_to_cart, preview_order, cancel_order) succeeded OR
          // entered an uncertain pending state (TOOL_TIMEOUT / MCP_BRIDGE_ERROR / abort).
          const summaryLines: string[] = mutatingToolCompleted
            ? [
                'Your requested action already completed, though the AI assistant hit a temporary issue before finishing its message:',
                ...completedMutationDescriptions.map((line) => `- ${line}`),
                ...(mutatingToolUncertain
                  ? [
                      `- Another state-changing action (${uncertainMutationTools.join(', ')}) returned an uncertain outcome (UNKNOWN_PENDING) and was not retried.`,
                    ]
                  : []),
                'I did not repeat the action. Please review your updated cart/order state or ask what you would like to do next.',
              ]
            : [
                `A state-changing action (${uncertainMutationTools.join(', ') || 'cart/order update'}) timed out or ended without confirmation (UNKNOWN_PENDING) before the assistant finished.`,
                'To prevent duplicate cart or order changes, I did not retry or repeat the action automatically.',
                'Please check your Cart or Orders first before trying again.',
              ];
          const safeSummaryText = summaryLines.join('\n');

          try {
            await chatStore.appendMessage(userId, {
              conversationId: conversation.id,
              role: 'system_note',
              content: mutatingToolUncertain
                ? `Primary assistant unavailable (${safeCode}) with uncertain mutation state (UNKNOWN_PENDING). Skipped Basic Mode replay to prevent duplicates.`
                : `Primary assistant unavailable (${safeCode}) after a completed action. Preserved completed state without re-running Basic Mode.`,
              languageHint: extracted.language,
              provider: 'orchestrator',
              metadata: {
                fallbackUsed: true,
                errorCode: safeCode,
                mutationPreserved: mutatingToolCompleted,
                uncertainMutationPending: mutatingToolUncertain,
              },
            });
          } catch {
            // Non-fatal fallback note persistence failure
          }

          emitEvent({ type: 'delta', data: { text: safeSummaryText } });
          providerResult = {
            provider: 'orchestrator-safe-summary',
            mode: 'basic',
            text: safeSummaryText,
            toolTraces: allTraces,
            updatedActiveRestaurantId: observedActiveRestaurantId,
            updatedLastPreviewConfirmationId: observedPreviewConfirmationId,
            metadata: {
              mutationPreserved: mutatingToolCompleted,
              uncertainMutationPending: mutatingToolUncertain,
              fallbackErrorCode: safeCode,
            },
          };
        } else {
          try {
            await chatStore.appendMessage(userId, {
              conversationId: conversation.id,
              role: 'system_note',
              content: `Primary assistant unavailable (${safeCode}). Switched to Basic Mode.`,
              languageHint: extracted.language,
              provider: 'orchestrator',
              metadata: { fallbackUsed: true, errorCode: safeCode },
            });
          } catch {
            // Non-fatal fallback note persistence failure
          }

          providerResult = await factory.basicProvider.runTurn({
            context,
            tools: AGENT_TOOL_DECLARATIONS,
            executeTool,
            emitEvent: trackedEmitEvent,
            maxToolRounds,
            timeoutMs,
            signal,
          });
        }
      }
    }
  } catch (error) {
    if (error instanceof AgentAbortedError || signal.aborted) {
      // Persist any restaurant/preview state from completed mutations before recording abort note.
      if (
        observedActiveRestaurantId !== undefined ||
        observedPreviewConfirmationId !== undefined
      ) {
        try {
          await chatStore.updateConversation(userId, conversation.id, {
            ...(observedActiveRestaurantId !== undefined
              ? { activeRestaurantId: observedActiveRestaurantId }
              : {}),
            ...(observedPreviewConfirmationId !== undefined
              ? { lastPreviewConfirmationId: observedPreviewConfirmationId }
              : {}),
          });
        } catch {
          // Non-fatal during abort cleanup.
        }
      }
      const hadMutationActivity = mutatingToolCompleted || mutatingToolUncertain || mutatingToolStarted;
      try {
        await chatStore.appendMessage(userId, {
          conversationId: conversation.id,
          role: 'system_note',
          content: hadMutationActivity
            ? `Client disconnected while a mutation was in progress or completed. Outcome is pending confirmation (UNKNOWN_PENDING). ${
                completedMutationDescriptions.length > 0
                  ? `Completed action(s) recorded: ${completedMutationDescriptions.join(' ')}`
                  : `In-flight or uncertain action(s): ${uncertainMutationTools.join(', ') || 'mutation'}`
              }`
            : 'Turn was cancelled because the client disconnected.',
          languageHint: extracted.language,
          provider: 'orchestrator',
          toolTraces: allTraces,
          metadata: {
            aborted: true,
            mutatingToolCompleted,
            mutatingToolUncertain: mutatingToolUncertain || (mutatingToolStarted && !mutatingToolCompleted),
          },
        });
      } catch {
        // Non-fatal during abort cleanup.
      }
      throw new AgentAbortedError();
    }
    throw error;
  } finally {
    await mcpBridge.close();
  }

  // Persist explicit soft preference memories safely (never overrides diet/allergens).
  const memoryUpdates: UserPreferenceMemoryDTO[] = [];
  let memoryPersistenceErrors = 0;
  const memoryErrorCodes: string[] = [];
  for (const memoryInput of extracted.explicitMemories) {
    try {
      const saved = await chatStore.upsertMemory(userId, memoryInput);
      memoryUpdates.push(saved);
    } catch (error) {
      memoryPersistenceErrors += 1;
      const errCode = error instanceof ChatStoreError ? error.code : 'MEMORY_PERSISTENCE_ERROR';
      memoryErrorCodes.push(errCode);
      // Observable diagnostic with code only (never logs user memory values or secrets).
      console.warn(`[agent] Failed to persist soft preference memory (${errCode}).`);
    }
  }

  // Persist updated conversation metadata (restaurant focus, preview ID, title, mode).
  const nextActiveRestaurantId =
    providerResult.updatedActiveRestaurantId !== undefined
      ? providerResult.updatedActiveRestaurantId
      : observedActiveRestaurantId !== undefined
        ? observedActiveRestaurantId
        : effectiveRestaurantId ?? null;
  const nextPreviewConfirmationId =
    providerResult.updatedLastPreviewConfirmationId !== undefined
      ? providerResult.updatedLastPreviewConfirmationId
      : observedPreviewConfirmationId !== undefined
        ? observedPreviewConfirmationId
        : conversation.lastPreviewConfirmationId ?? null;

  const conversationUpdates: {
    activeRestaurantId?: string | null;
    lastPreviewConfirmationId?: string | null;
    mode?: ConversationMode;
    title?: string;
  } = {
    activeRestaurantId: nextActiveRestaurantId,
    lastPreviewConfirmationId: nextPreviewConfirmationId,
    mode: requestedMode,
  };
  if (conversation.title === 'New Conversation' && existingHistory.length === 0) {
    conversationUpdates.title = buildConversationTitle(trimmedMessage);
  }

  conversation = await chatStore.updateConversation(userId, conversation.id, conversationUpdates);

  // Persist assistant response with sanitized tool traces.
  const assistantMessageRecord = await chatStore.appendMessage(userId, {
    conversationId: conversation.id,
    role: 'assistant',
    content: providerResult.text,
    languageHint: extracted.language,
    provider: providerResult.provider,
    toolTraces: allTraces,
    metadata: {
      mode: providerResult.mode,
      fallbackUsed,
      ...(fallbackReason ? { fallbackReason } : {}),
      ...(providerResult.metadata ?? {}),
      ...(extracted.memoryIgnoredReason ? { memoryIgnoredReason: extracted.memoryIgnoredReason } : {}),
      ...(memoryPersistenceErrors > 0
        ? { memoryPersistenceErrors, memoryErrorCodes }
        : {}),
    },
  });

  emitEvent({
    type: 'done',
    data: {
      conversationId: conversation.id,
      userMessageId: userMessageRecord.id,
      assistantMessageId: assistantMessageRecord.id,
      mode: providerResult.mode,
      provider: providerResult.provider,
      fallbackUsed,
      toolCount: allTraces.length,
      activeRestaurantId: conversation.activeRestaurantId,
      lastPreviewConfirmationId: conversation.lastPreviewConfirmationId,
      memoryUpdates,
    },
  });

  return {
    conversationId: conversation.id,
    userMessageId: userMessageRecord.id,
    assistantMessageId: assistantMessageRecord.id,
    mode: providerResult.mode,
    provider: providerResult.provider,
    fallbackUsed,
    toolTraces: allTraces,
    memoryUpdates,
    ...(memoryPersistenceErrors > 0 ? { memoryPersistenceErrors } : {}),
  };
}
