/**
 * Provider-neutral model gateway contracts.
 * The runtime consumes these contracts; provider adapters implement them.
 */

import type {
  Message,
  ModelName,
  ProviderName,
  ToolCall,
  ToolCallId,
} from '../domain/contracts.js';

export type { ProviderName, ModelName, ToolCall } from '../domain/contracts.js';

// ============================================================================
// Provider Capabilities
// ============================================================================

export interface ProviderCapabilities {
  readonly model: ModelName;
  readonly provider: ProviderName;
  readonly streaming: boolean;
  readonly toolCalling: boolean;
  readonly vision: boolean;
  readonly structuredOutput: boolean;
  readonly maxTokens: number;
  readonly contextWindow: number;
}

// ============================================================================
// Model Response
// ============================================================================

export interface ModelResponse {
  readonly content: string;
  readonly toolCalls: readonly ToolCall[];
  readonly usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
  readonly stopReason: 'end_turn' | 'max_tokens' | 'tool_use' | 'error';
  readonly model: ModelName;
}

// ============================================================================
// Streaming Chunks
// ============================================================================

export type StreamChunk =
  | { readonly type: 'content'; readonly text: string }
  | { readonly type: 'tool_call'; readonly toolCall: ToolCall }
  | {
      readonly type: 'tool_call_delta';
      readonly toolCallId: ToolCallId;
      readonly partial: Partial<ToolCall>;
      /** Raw (possibly incomplete) JSON fragment appended to the tool arguments. */
      readonly argumentsDelta?: string;
    }
  | {
      readonly type: 'usage';
      readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
    }
  | {
      /**
       * The reason why the provider stopped the stream.
       *
       * A stream that ends because the model reached the limit of its
       * tokens is not a finished answer: the runtime must know, or it
       * reports a truncated answer as a success.
       */
      readonly type: 'stop_reason';
      readonly stopReason: ModelResponse['stopReason'];
    }
  | { readonly type: 'error'; readonly error: Error };

// ============================================================================
// Tool Schema (for provider requests)
// ============================================================================

export interface ToolSchema {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

// ============================================================================
// Provider Protocol
// ============================================================================

export interface Provider {
  readonly name: ProviderName;
  capabilitiesFor(model: ModelName): ProviderCapabilities;
  request(
    model: ModelName,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): Promise<ModelResponse>;
  streamRequest?(
    model: ModelName,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): AsyncIterable<StreamChunk>;
}

// ============================================================================
// Provider Registry
// ============================================================================

export type ProviderFactory = (config: ProviderConfig) => Provider;

export interface ProviderConfig {
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly timeout?: number;
  readonly extraHeaders?: Readonly<Record<string, string>>;
}

export interface ProviderRegistry {
  register(name: ProviderName, factory: ProviderFactory): void;
  /** Build a provider without credentials; `undefined` when it needs them. */
  get(name: ProviderName): Provider | undefined;
  /** Whether a provider is registered, without instantiating it. */
  has(name: ProviderName): boolean;
  list(): readonly ProviderName[];
  createFromConfig(config: {
    provider: ProviderName;
    model?: ModelName;
    apiKey?: string;
  }): Provider;
}

// ============================================================================
// Model Catalog
// ============================================================================

export interface CatalogModel {
  readonly id: string;
  readonly name: string;
  readonly inputPrice: number | null;
  readonly outputPrice: number | null;
  readonly toolCall: boolean | null;
  readonly contextLimit: number | null;
  readonly priceStatus: 'free' | 'paid' | 'unknown';
}

export interface ProviderCatalog {
  readonly provider: ProviderName;
  readonly providerName: string;
  readonly models: readonly CatalogModel[];
  readonly liveInventoryVerified: boolean | null;
  readonly warning: string | null;
}

// Supported catalog providers (using string keys for compatibility)
export const SUPPORTED_CATALOG_PROVIDERS = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google Gemini',
  nvidia: 'NVIDIA NIM',
  lapisllm: 'LapisLLM',
} as const;

export type CatalogProviderName = keyof typeof SUPPORTED_CATALOG_PROVIDERS;
