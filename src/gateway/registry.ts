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
import type { ModelResponse, ToolSchema } from './contracts.js';

// ============================================================================
// Fake Provider (for testing)
// ============================================================================

export class FakeProvider implements Provider {
  readonly name = 'fake' as ProviderName;
  private responses: ModelResponse[] = [];
  private error?: Error;
  public calls: Array<{
    model: ModelName;
    messages: readonly Message[];
    tools: readonly ToolSchema[];
  }> = [];

  constructor(responses: ModelResponse[] = [], error?: Error) {
    this.responses = [...responses];
    this.error = error;
  }

  capabilitiesFor(model: ModelName): ProviderCapabilities {
    return {
      model,
      provider: this.name,
      streaming: false,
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

export abstract class BaseProvider implements Provider {
  abstract readonly name: ProviderName;

  abstract capabilitiesFor(model: ModelName): ProviderCapabilities;

  abstract request(
    model: ModelName,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): Promise<ModelResponse>;

  /**
   * There is no default streaming here.
   *
   * A provider that does not implement `streamRequest` has no native
   * stream: the runtime then asks for a completed response and shows it as
   * it is. Splitting a completed response into chunks would simulate a
   * stream that does not exist, and the interface would show a progress
   * that the provider never sent.
   */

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
