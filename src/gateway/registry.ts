/**
 * Provider registry implementation.
 */

import type { Message } from '../domain/contracts.js';
import { AnthropicProvider } from './adapters/anthropic.js';
import { GoogleProvider } from './adapters/google.js';
import { LapisLLMProvider } from './adapters/lapisllm.js';
import { NvidiaNIMProvider } from './adapters/nvidia.js';
import { OpenAIProvider } from './adapters/openai.js';
import type {
  ModelName,
  Provider,
  ProviderCapabilities,
  ProviderFactory,
  ProviderName,
  ProviderRegistry,
} from './contracts.js';
import type { ModelResponse, StreamChunk, ToolSchema } from './contracts.js';

// ============================================================================
// Fake Provider (for testing)
// ============================================================================

/**
 * The fake provider.
 *
 * It is the provider of the tests and of the `--provider fake` mode: it
 * answers what the test wrote, without any key and without any network.
 *
 * The fake never builds a stream from a completed response. A stream is a
 * list of events that the test writes, and the fake sends them as they
 * are: a stream that the provider did not send must not be simulated. The
 * fake has no stream at all when the test did not write one, and it says
 * so in its capabilities.
 */
export class FakeProvider implements Provider {
  readonly name = 'fake' as ProviderName;
  private responses: ModelResponse[] = [];
  private streams: (readonly StreamChunk[])[] = [];
  private error?: Error;
  private readonly supportsStreaming: boolean;
  public calls: Array<{
    model: ModelName;
    messages: readonly Message[];
    tools: readonly ToolSchema[];
  }> = [];

  /**
   * The stream of the provider.
   *
   * It is set only when the test wrote a stream: a provider without a
   * stream must not have the method, so that the runtime asks it for a
   * completed response.
   */
  streamRequest?: (
    model: ModelName,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ) => AsyncIterable<StreamChunk>;

  constructor(
    responses: ModelResponse[] = [],
    error?: Error,
    streams: readonly (readonly StreamChunk[])[] = []
  ) {
    this.responses = [...responses];
    this.error = error;
    this.streams = [...streams];
    this.supportsStreaming = streams.length > 0;

    if (this.supportsStreaming) {
      this.streamRequest = (model, messages, tools) => this.stream(model, messages, tools);
    }
  }

  capabilitiesFor(model: ModelName): ProviderCapabilities {
    return {
      model,
      provider: this.name,
      // The fake streams only when the test wrote a stream.
      streaming: this.supportsStreaming,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 4096,
      contextWindow: 8192,
    };
  }

  async request(
    model: ModelName,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): Promise<ModelResponse> {
    this.calls.push({ model, messages, tools });
    if (this.error) throw this.error;
    if (this.responses.length > 0) {
      return this.responses.shift()!;
    }
    return {
      content: 'ok',
      toolCalls: [],
      stopReason: 'end_turn',
      model,
    };
  }

  /** Send the events that the test wrote, as they were written. */
  private async *stream(
    model: ModelName,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): AsyncIterable<StreamChunk> {
    this.calls.push({ model, messages, tools });
    if (this.error) throw this.error;

    const next = this.streams.shift();
    if (!next) {
      throw new Error('FakeProvider has no stream left to send');
    }

    for (const chunk of next) {
      yield chunk;
    }
  }
}

// ============================================================================
// Registry Implementation
// ============================================================================

export class ProviderRegistryImpl implements ProviderRegistry {
  private factories = new Map<ProviderName, ProviderFactory>();

  register(name: ProviderName, factory: ProviderFactory): void {
    this.factories.set(name, factory);
  }

  /**
   * Look up a provider without configuration.
   *
   * Providers that require credentials cannot be built here, so this lookup
   * returns `undefined` for them instead of throwing: it answers "is this
   * provider available?", not "build this provider". Use `has` to test
   * registration without instantiating anything.
   */
  get(name: ProviderName): Provider | undefined {
    const factory = this.factories.get(name);
    if (!factory) return undefined;
    try {
      return factory({});
    } catch {
      return undefined;
    }
  }

  /** Whether a provider is registered, without instantiating it. */
  has(name: ProviderName): boolean {
    return this.factories.has(name);
  }

  list(): readonly ProviderName[] {
    return Array.from(this.factories.keys());
  }

  createFromConfig(config: {
    provider: ProviderName;
    model?: ModelName;
    apiKey?: string;
  }): Provider {
    const factory = this.factories.get(config.provider);
    if (!factory) {
      throw new Error(`Unknown provider: ${config.provider}`);
    }
    return factory({
      apiKey: config.apiKey,
      baseUrl: undefined,
      timeout: 60000,
    });
  }

  initializeBuiltins(): void {
    this.register('fake', () => new FakeProvider());
    this.register('anthropic', (config) => new AnthropicProvider(config));
    this.register('openai', (config) => new OpenAIProvider(config));
    this.register('google', (config) => new GoogleProvider(config));
    this.register('nvidia', (config) => new NvidiaNIMProvider(config));
    this.register('lapisllm', (config) => new LapisLLMProvider(config));
  }
}

// ============================================================================
// Singleton Instance
// ============================================================================

let globalRegistry: ProviderRegistryImpl | null = null;

export function getProviderRegistry(): ProviderRegistryImpl {
  if (!globalRegistry) {
    globalRegistry = new ProviderRegistryImpl();
    globalRegistry.initializeBuiltins();
  }
  return globalRegistry;
}

export function setProviderRegistry(registry: ProviderRegistryImpl): void {
  globalRegistry = registry;
}

// ============================================================================
// Provider Adapter Base Class
// ============================================================================

/**
 * The base of the adapters.
 *
 * There is no default streaming here: a provider that does not implement
 * `streamRequest` has no native stream. The runtime then asks it for a
 * completed response and shows it as it is. Splitting a completed response
 * into chunks would simulate a stream that does not exist, and the
 * interface would show a progress that the provider never sent.
 */
export abstract class BaseProvider implements Provider {
  abstract readonly name: ProviderName;

  abstract capabilitiesFor(model: ModelName): ProviderCapabilities;

  abstract request(
    model: ModelName,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): Promise<ModelResponse>;

  protected formatMessages(messages: readonly Message[]): Array<{ role: string; content: string }> {
    return messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));
  }

  protected formatTools(tools: readonly ToolSchema[]): Array<{
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
  }> {
    return tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      },
    }));
  }
}
