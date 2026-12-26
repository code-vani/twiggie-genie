import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ContextualDiscoverySignals } from '../../shared/types/context.ts';
import type { ConversationalConstraints } from '../../shared/types/policy.ts';
import type { ToolTraceEntry } from '../../shared/types/chat.ts';
import type { CommerceStore } from '../commerce/store.ts';
import { sanitizeJsonForPersistence } from '../chat/store.ts';
import { createTwiggyMcpServer } from '../mcp/server.ts';
import {
  AGENT_EXECUTABLE_TOOL_NAMES,
  AgentAbortedError,
  DEFAULT_MCP_TOOL_TIMEOUT_MS,
  type AgentToolCallRequest,
  type AgentToolExecutionOutcome,
} from './types.ts';

const ALLOWED_TOOL_SET: ReadonlySet<string> = new Set(AGENT_EXECUTABLE_TOOL_NAMES);

const FORBIDDEN_ARG_KEYS = new Set([
  'user_id',
  'userid',
  'diet',
  'max_total',
  'maxtotal',
  'max_eta',
  'maxetaminutes',
  'exclude_allergens',
  'excludeallergens',
  'constraints',
  'reset_constraints',
  'explicit_user_reset',
  'explicituserreset',
]);

export interface McpClientBridgeOptions {
  /** Server-derived authenticated user ID (never from LLM arguments). */
  userId: string;
  commerceStore: CommerceStore;
  /** Server-derived tightening-only constraints (never from LLM arguments). */
  applicationConstraints?: ConversationalConstraints | null;
  /** Optional server-derived tightening-only diet (e.g. 'jain' for a 'veg' user). */
  applicationStrictDiet?: 'jain' | 'veg' | 'eggetarian' | null;
  /** Optional server-derived contextual ranking signals (never from LLM arguments). */
  applicationContextualSignals?: ContextualDiscoverySignals | null;
  /** Optional caller abort signal checked before bridge creation and before each tool call. */
  signal?: AbortSignal;
  /** Bounded per-tool execution timeout in milliseconds. */
  toolTimeoutMs?: number;
}

export interface McpClientBridge {
  executeTool(request: AgentToolCallRequest): Promise<AgentToolExecutionOutcome>;
  listServerToolNames(): Promise<string[]>;
  close(): Promise<void>;
}

export function summarizeToolInput(toolName: string, args: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args ?? {})) {
    if (FORBIDDEN_ARG_KEYS.has(key.toLowerCase())) continue;
    clean[key] = value;
  }
  const sanitized = sanitizeJsonForPersistence({
    tool: toolName,
    ...clean,
  }) as Record<string, unknown>;
  delete sanitized.tool;
  return sanitized;
}

function summarizeToolResult(
  toolName: string,
  payload: Record<string, unknown> | null,
  ok: boolean
): Record<string, unknown> {
  if (!payload || !ok) {
    return payload
      ? (sanitizeJsonForPersistence({
          code: payload.code ?? null,
          error: typeof payload.error === 'string' ? payload.error.slice(0, 240) : null,
        }) as Record<string, unknown>)
      : {};
  }

  let summary: Record<string, unknown> = {};
  switch (toolName) {
    case 'search_restaurants': {
      const restaurants = Array.isArray(payload.restaurants) ? payload.restaurants : [];
      const quarantinedCount = restaurants.filter(
        (r) => r && typeof r === 'object' && (r as { hasSuspiciousContent?: boolean }).hasSuspiciousContent
      ).length;
      summary = {
        totalMatched: payload.total_restaurants_matched ?? restaurants.length,
        returnedCount: restaurants.length,
        topRestaurantIds: restaurants
          .slice(0, 5)
          .map((r) => (r as { id?: string }).id)
          .filter(Boolean),
        quarantinedDescriptionsCount: quarantinedCount,
        whyNothingMatched: payload.why_nothing_matched
          ? (payload.why_nothing_matched as { primaryBottleneckStage?: string | null }).primaryBottleneckStage ?? 'no_match'
          : null,
        allergenLimitationsCount: Array.isArray(payload.allergen_limitations)
          ? payload.allergen_limitations.length
          : 0,
      };
      break;
    }
    case 'get_menu': {
      const restaurant = payload.restaurant as { id?: string; name?: string; hasSuspiciousContent?: boolean } | undefined;
      const items = Array.isArray(payload.items) ? payload.items : [];
      const eligibleCount = items.filter(
        (i) => i && typeof i === 'object' && (i as { eligible?: boolean }).eligible
      ).length;
      summary = {
        restaurantId: restaurant?.id ?? null,
        restaurantName: restaurant?.name ?? null,
        descriptionQuarantined: Boolean(restaurant?.hasSuspiciousContent),
        totalItems: items.length,
        eligibleCount,
        ineligibleCount: items.length - eligibleCount,
      };
      break;
    }
    case 'add_to_cart':
    case 'view_cart': {
      const cart = payload.cart as {
        restaurant?: { id?: string; name?: string } | null;
        itemCount?: number;
        subtotal?: number;
        estimatedEta?: { estimatedMinutes?: number } | null;
      } | undefined;
      summary = {
        restaurantId: cart?.restaurant?.id ?? null,
        restaurantName: cart?.restaurant?.name ?? null,
        itemCount: cart?.itemCount ?? 0,
        subtotal: cart?.subtotal ?? 0,
        estimatedEtaMinutes: cart?.estimatedEta?.estimatedMinutes ?? null,
        confirmationInvalidated: payload.confirmation_invalidated ?? false,
      };
      break;
    }
    case 'preview_order': {
      summary = {
        confirmationId: payload.confirmation_id ?? null,
        expiresAt: payload.expires_at ?? null,
        subtotal: payload.subtotal ?? null,
        total: payload.total ?? null,
        requiresAcknowledgement: Boolean(payload.requires_acknowledgement),
        acknowledgementReasons: Array.isArray(payload.acknowledgement_reasons)
          ? payload.acknowledgement_reasons
          : [],
        restaurantId: (payload.restaurant as { id?: string } | undefined)?.id ?? null,
      };
      break;
    }
    case 'track_order':
    case 'cancel_order': {
      const order = payload.order as {
        orderId?: string;
        status?: string;
        total?: number;
        restaurantName?: string;
        estimatedEtaMinutes?: number;
      } | undefined;
      summary = {
        orderId: order?.orderId ?? null,
        status: order?.status ?? null,
        total: order?.total ?? null,
        restaurantName: order?.restaurantName ?? null,
        estimatedEtaMinutes: order?.estimatedEtaMinutes ?? null,
      };
      break;
    }
    default: {
      summary = { ok: true };
    }
  }

  return sanitizeJsonForPersistence(summary) as Record<string, unknown>;
}

function parseMcpToolResult(result: Awaited<ReturnType<Client['callTool']>>): {
  isError: boolean;
  payload: Record<string, unknown> | null;
} {
  if (
    !result.isError &&
    result.structuredContent &&
    typeof result.structuredContent === 'object'
  ) {
    return {
      isError: false,
      payload: result.structuredContent as Record<string, unknown>,
    };
  }
  const content = Array.isArray(result.content) ? result.content : [];
  const textPart = content.find(
    (entry): entry is { type: 'text'; text: string } =>
      Boolean(entry && typeof entry === 'object' && 'type' in entry && entry.type === 'text')
  );
  if (!textPart) {
    return { isError: Boolean(result.isError), payload: null };
  }
  try {
    const parsed = JSON.parse(textPart.text);
    return {
      isError: Boolean(result.isError),
      payload: parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : { value: parsed },
    };
  } catch {
    return {
      isError: Boolean(result.isError),
      payload: { error: textPart.text },
    };
  }
}

function sanitizeToolArgsForMcp(rawArgs: Record<string, unknown>): {
  cleanArgs: Record<string, unknown>;
  strippedKeys: string[];
} {
  const cleanArgs: Record<string, unknown> = {};
  const strippedKeys: string[] = [];
  for (const [key, value] of Object.entries(rawArgs ?? {})) {
    if (FORBIDDEN_ARG_KEYS.has(key.toLowerCase())) {
      strippedKeys.push(key);
      continue;
    }
    cleanArgs[key] = value;
  }
  return { cleanArgs, strippedKeys };
}

/**
 * In-process MCP bridge connecting the official `@modelcontextprotocol/sdk` Client
 * directly to `createTwiggyMcpServer` over `InMemoryTransport`.
 *
 * Safeguards:
 * - Zero HTTP loopback / zero bearer token forwarding.
 * - Uses server-derived `userId` and trusted tightening-only `applicationConstraints`.
 * - Hard-blocks autonomous `place_order` execution inside the agent loop.
 * - Strips forbidden policy/identity keys if supplied by model output.
 * - Produces secret-sanitized `ToolTraceEntry` summaries.
 */
function callWithTimeoutAndAbort<T>(
  work: () => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AgentAbortedError('Request cancelled before tool execution completed.'));
      return;
    }

    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new AgentAbortedError('Request cancelled during tool execution.'));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      const timeoutError = new Error(`Tool execution timed out after ${timeoutMs}ms.`);
      timeoutError.name = 'ToolTimeoutError';
      reject(timeoutError);
    }, Math.max(50, timeoutMs));

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    work().then(
      (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export async function createInProcessMcpBridge(
  options: McpClientBridgeOptions
): Promise<McpClientBridge> {
  if (options.signal?.aborted) {
    throw new AgentAbortedError('Request aborted before creating MCP bridge.');
  }

  const toolTimeoutMs = options.toolTimeoutMs ?? DEFAULT_MCP_TOOL_TIMEOUT_MS;

  const server: McpServer = createTwiggyMcpServer({
    userId: options.userId,
    commerceStore: options.commerceStore,
    applicationConstraints: options.applicationConstraints ?? null,
    applicationStrictDiet: options.applicationStrictDiet ?? null,
    applicationContextualSignals: options.applicationContextualSignals ?? null,
  });

  const client = new Client({
    name: 'twiggy-genie-agent-bridge',
    version: '1.0.0',
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
  } catch (error) {
    await Promise.allSettled([client.close(), server.close()]);
    throw error;
  }

  let closed = false;

  return {
    async listServerToolNames() {
      const response = await client.listTools();
      return response.tools.map((t) => t.name);
    },

    async executeTool(request: AgentToolCallRequest): Promise<AgentToolExecutionOutcome> {
      if (options.signal?.aborted) {
        throw new AgentAbortedError('Request aborted before tool execution.');
      }
      const startedAt = Date.now();
      const inputSummary = summarizeToolInput(request.toolName, request.args ?? {});

      // Hard architectural guard: never allow autonomous order placement inside the agent loop.
      if (request.toolName === 'place_order') {
        const errorCode = 'CONFIRMATION_REQUIRED';
        const errorMessage =
          'Autonomous order placement is disabled. Present the Safety Receipt preview to the user and ask them to confirm explicitly via POST /api/orders/place.';
        const durationMs = Date.now() - startedAt;
        const trace: ToolTraceEntry = {
          callId: request.callId,
          toolName: request.toolName,
          ok: false,
          durationMs,
          inputSummary,
          resultSummary: { blocked: true, reason: errorCode },
          errorCode,
          errorMessage,
        };
        return {
          ok: false,
          callId: request.callId,
          toolName: request.toolName,
          data: { error: errorMessage, code: errorCode },
          errorCode,
          errorMessage,
          durationMs,
          trace,
        };
      }

      if (!ALLOWED_TOOL_SET.has(request.toolName)) {
        const errorCode = 'TOOL_NOT_ALLOWED';
        const errorMessage = `Tool "${request.toolName}" is not available to the agent.`;
        const durationMs = Date.now() - startedAt;
        const trace: ToolTraceEntry = {
          callId: request.callId,
          toolName: request.toolName,
          ok: false,
          durationMs,
          inputSummary,
          resultSummary: {},
          errorCode,
          errorMessage,
        };
        return {
          ok: false,
          callId: request.callId,
          toolName: request.toolName,
          data: { error: errorMessage, code: errorCode },
          errorCode,
          errorMessage,
          durationMs,
          trace,
        };
      }

      const { cleanArgs, strippedKeys } = sanitizeToolArgsForMcp(request.args ?? {});
      if (strippedKeys.length > 0) {
        inputSummary._strippedPolicyKeys = strippedKeys;
      }

      try {
        // Bound wait time and observe abort signal. Note: this stops awaiting the
        // tool result and allows transport cleanup, but cannot forcibly cancel an
        // in-flight PostgreSQL query if the underlying driver lacks cancellation.
        const rawResult = await callWithTimeoutAndAbort(
          () =>
            client.callTool({
              name: request.toolName,
              arguments: cleanArgs,
            }),
          toolTimeoutMs,
          options.signal
        );
        const { isError, payload } = parseMcpToolResult(rawResult);
        const durationMs = Date.now() - startedAt;

        if (isError) {
          const errorCode =
            typeof payload?.code === 'string' ? payload.code : 'TOOL_EXECUTION_ERROR';
          const errorMessage =
            typeof payload?.error === 'string'
              ? payload.error
              : `Tool "${request.toolName}" failed.`;
          const trace: ToolTraceEntry = {
            callId: request.callId,
            toolName: request.toolName,
            ok: false,
            durationMs,
            inputSummary,
            resultSummary: summarizeToolResult(request.toolName, payload, false),
            errorCode,
            errorMessage: (sanitizeJsonForPersistence(errorMessage) as string).slice(0, 400),
          };
          return {
            ok: false,
            callId: request.callId,
            toolName: request.toolName,
            data: payload,
            errorCode,
            errorMessage: trace.errorMessage ?? errorMessage,
            durationMs,
            trace,
          };
        }

        const safeData = payload
          ? (sanitizeJsonForPersistence(payload) as Record<string, unknown>)
          : {};
        const trace: ToolTraceEntry = {
          callId: request.callId,
          toolName: request.toolName,
          ok: true,
          durationMs,
          inputSummary,
          resultSummary: summarizeToolResult(request.toolName, safeData, true),
          errorCode: null,
          errorMessage: null,
        };
        return {
          ok: true,
          callId: request.callId,
          toolName: request.toolName,
          data: safeData,
          errorCode: null,
          errorMessage: null,
          durationMs,
          trace,
        };
      } catch (error) {
        if (error instanceof AgentAbortedError) {
          throw error;
        }
        const durationMs = Date.now() - startedAt;
        const isTimeout = error instanceof Error && error.name === 'ToolTimeoutError';
        const errorCode = isTimeout ? 'TOOL_TIMEOUT' : 'MCP_BRIDGE_ERROR';
        const message =
          error instanceof Error ? error.message : 'Unexpected MCP bridge error.';
        const safeMessage = (sanitizeJsonForPersistence(message) as string).slice(0, 400);
        const trace: ToolTraceEntry = {
          callId: request.callId,
          toolName: request.toolName,
          ok: false,
          durationMs,
          inputSummary,
          resultSummary: isTimeout ? { timedOut: true } : {},
          errorCode,
          errorMessage: safeMessage,
        };
        return {
          ok: false,
          callId: request.callId,
          toolName: request.toolName,
          data: { error: safeMessage, code: errorCode },
          errorCode,
          errorMessage: safeMessage,
          durationMs,
          trace,
        };
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      await Promise.allSettled([client.close(), server.close()]);
    },
  };
}
