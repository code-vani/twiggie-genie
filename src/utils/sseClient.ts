import type {
  AgentSseEvent,
  AgentSseEventType,
  ChatStreamRequestPayload,
} from '../../shared/types/agent.ts';
import { AGENT_SSE_EVENT_TYPES } from '../../shared/types/agent.ts';
import { ApiError } from '../api/apiClient.ts';

const KNOWN_SSE_EVENT_SET = new Set<string>(AGENT_SSE_EVENT_TYPES);

export function parseSseBlock(rawBlock: string): AgentSseEvent | null {
  const normalized = rawBlock.replace(/\r\n/g, '\n').trim();
  if (!normalized) return null;

  const lines = normalized.split('\n');
  let eventType = '';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      eventType = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (!eventType || dataLines.length === 0 || !KNOWN_SSE_EVENT_SET.has(eventType)) {
    return null;
  }

  const rawData = dataLines.join('\n');
  try {
    const parsedData = JSON.parse(rawData);
    return {
      type: eventType as AgentSseEventType,
      data: parsedData,
    } as AgentSseEvent;
  } catch {
    return null;
  }
}

export async function consumeSseResponse(
  response: Response,
  onEvent: (event: AgentSseEvent) => void
): Promise<void> {
  if (!response.body) {
    throw new ApiError('Streaming response body is unavailable.', response.status);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (value) {
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let delimiterIndex = buffer.indexOf('\n\n');
      while (delimiterIndex !== -1) {
        const block = buffer.slice(0, delimiterIndex);
        buffer = buffer.slice(delimiterIndex + 2);
        const event = parseSseBlock(block);
        if (event) {
          onEvent(event);
        }
        delimiterIndex = buffer.indexOf('\n\n');
      }
    }
    if (done) break;
  }

  const tail = decoder.decode();
  if (tail) {
    buffer += tail.replace(/\r\n/g, '\n');
  }
  if (buffer.trim().length > 0) {
    const trailingEvent = parseSseBlock(buffer);
    if (trailingEvent) {
      onEvent(trailingEvent);
    }
  }
}

export async function streamChatTurn(
  token: string,
  payload: ChatStreamRequestPayload,
  onEvent: (event: AgentSseEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const response = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    let errorMessage = `Chat stream failed with status ${response.status}.`;
    let errorCode: string | undefined;
    try {
      const errJson = (await response.json()) as { error?: string; code?: string };
      if (errJson.error) errorMessage = errJson.error;
      if (errJson.code) errorCode = errJson.code;
    } catch {}
    throw new ApiError(errorMessage, response.status, errorCode);
  }

  await consumeSseResponse(response, onEvent);
}
