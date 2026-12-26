import type { LlmConfigSummary } from '../../shared/types/agent.ts';
import { BasicModeProvider } from './basicModeProvider.ts';
import { GeminiProvider } from './geminiProvider.ts';
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_LLM_TIMEOUT_MS,
  type AgentModelProvider,
} from './types.ts';

export function resolveLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfigSummary {
  const rawProvider = env.LLM_PROVIDER?.trim().toLowerCase();
  const provider: 'gemini' | 'basic' = rawProvider === 'basic' ? 'basic' : 'gemini';
  const model = env.LLM_MODEL?.trim() || DEFAULT_GEMINI_MODEL;

  const rawTimeout = env.LLM_TIMEOUT_MS ? Number(env.LLM_TIMEOUT_MS) : DEFAULT_LLM_TIMEOUT_MS;
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout >= 1000 && rawTimeout <= 120_000
      ? Math.round(rawTimeout)
      : DEFAULT_LLM_TIMEOUT_MS;

  const apiKeyConfigured = Boolean(env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim().length > 0);

  return {
    provider,
    model,
    timeoutMs,
    apiKeyConfigured,
  };
}

export interface CreateAgentProviderResult {
  primaryProvider: AgentModelProvider | null;
  basicProvider: AgentModelProvider;
  config: LlmConfigSummary;
  unavailableReason?: string;
}

export function createAgentProviderFactory(options: {
  env?: NodeJS.ProcessEnv;
  overrideProvider?: AgentModelProvider;
  overrideBasicProvider?: AgentModelProvider;
} = {}): CreateAgentProviderResult {
  const config = resolveLlmConfig(options.env ?? process.env);
  const basicProvider = options.overrideBasicProvider ?? new BasicModeProvider();

  if (options.overrideProvider) {
    return {
      primaryProvider: options.overrideProvider,
      basicProvider,
      config,
    };
  }

  if (config.provider === 'basic') {
    return {
      primaryProvider: null,
      basicProvider,
      config,
      unavailableReason: 'LLM_PROVIDER is set to "basic".',
    };
  }

  if (!config.apiKeyConfigured) {
    return {
      primaryProvider: null,
      basicProvider,
      config,
      unavailableReason: 'GEMINI_API_KEY is not configured; using deterministic Basic Mode.',
    };
  }

  return {
    primaryProvider: new GeminiProvider({
      apiKey: (options.env ?? process.env).GEMINI_API_KEY,
      model: config.model,
    }),
    basicProvider,
    config,
  };
}
