/**
 * Provider-neutral model gateway contracts.
 * The runtime consumes these contracts; provider adapters implement them.
 *
 * The schemas of the contracts are the source of the types: they live in
 * the domain, and the types are derived from them. An answer that does not
 * match its schema is refused where it enters, and not three layers later.
 */

import { z } from 'zod';
import type { Message, ModelName, ProviderName } from '../domain/contracts.js';
import type { ModelResponse, ProviderCapabilities, ToolSchema } from '../domain/schemas.js';
import {
  PartialToolCallSchema,
  ToolCallIdSchema,
  ToolCallSchema,
  UsageSchema,
} from '../domain/schemas.js';

export type { ProviderName, ModelName, ToolCall } from '../domain/contracts.js';

export type {
  ModelRequest,
  ModelResponse,
  ProviderCapabilities,
  StopReason,
  ToolSchema,
  Usage,
} from '../domain/schemas.js';

export {
  ModelRequestSchema,
  ModelResponseSchema,
  ProviderCapabilitiesSchema,
  StopReasonSchema,
  ToolSchemaSchema,
  UsageSchema,
} from '../domain/schemas.js';

// ============================================================================
// Streaming Chunks
// ============================================================================

/**
 * A chunk of a stream.
 *
 * The schema is the source of the type: a chunk that does not match it is
 * refused at the boundary of the provider.
 */
export const StreamChunkSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('content'), text: z.string() }),
  z.object({ type: z.literal('tool_call'), toolCall: ToolCallSchema }),
  z.object({
    type: z.literal('tool_call_delta'),
    toolCallId: ToolCallIdSchema,
    partial: PartialToolCallSchema,
    /** Raw (possibly incomplete) JSON fragment appended to the tool arguments. */
    argumentsDelta: z.string().optional(),
  }),
  z.object({
    type: z.literal('usage'),
    // The usage of a stream is the usage of the contract: a count of
    // tokens that is negative, or that is not a whole number, is refused
    // at the boundary of the provider.
    usage: UsageSchema,
  }),
  z.object({
    /**
     * The reason why the provider stopped the stream.
     *
     * A stream that ends because the model reached the limit of its
     * tokens is not a finished answer: the runtime must know, or it
     * reports a truncated answer as a success.
     */
    type: z.literal('stop_reason'),
    stopReason: z.enum(['end_turn', 'max_tokens', 'tool_use', 'error']),
  }),
  z.object({ type: z.literal('error'), error: z.instanceof(Error) }),
]);

export type StreamChunk = z.infer<typeof StreamChunkSchema>;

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
