/**
 * Anthropic Messages API adapter.
 */

import type {
  Provider,
  ProviderCapabilities,
  ProviderConfig,
  ModelResponse,
  StreamChunk,
  ToolSchema,
  ToolCall,
} from '../contracts.js';
import type { Message, ToolCallId } from '../../domain/contracts.js';

const DEFAULT_BASE_URL = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 4096;

export class AnthropicProvider implements Provider {
  readonly name = 'anthropic' as const;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeout: number;
  private readonly extraHeaders: Readonly<Record<string, string>>;

  constructor(config: ProviderConfig) {
    if (!config.apiKey) {
      throw new Error('Anthropic API key is required (ANTHROPIC_API_KEY)');
    }
    this.apiKey = config.apiKey;
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeout = config.timeout ?? 60000;
    this.extraHeaders = config.extraHeaders ?? {};
  }

  capabilitiesFor(model: string): ProviderCapabilities {
    return {
      model: model as any,
      provider: this.name,
      streaming: true,
      toolCalling: true,
      vision: true,
      structuredOutput: false,
      maxTokens: DEFAULT_MAX_TOKENS,
      contextWindow: 200000, // Varies by model
    };
  }

  async request(model: string, messages: readonly Message[], tools: readonly ToolSchema[]): Promise<ModelResponse> {
    const { system, chatMessages } = this.formatMessages(messages);
    const body: Record<string, unknown> = {
      model,
      max_tokens: DEFAULT_MAX_TOKENS,
      messages: chatMessages,
      stream: false,
    };

    if (system) {
      body.system = system;
    }
    if (tools.length > 0) {
      body.tools = tools.map(t => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      }));
    }

    const response = await this.post('/messages', body);
    return this.parseResponse(response, model);
  }

  async *streamRequest(model: string, messages: readonly Message[], tools: readonly ToolSchema[]): AsyncIterable<StreamChunk> {
    const { system, chatMessages } = this.formatMessages(messages);
    const body: Record<string, unknown> = {
      model,
      max_tokens: DEFAULT_MAX_TOKENS,
      messages: chatMessages,
      stream: true,
    };

    if (system) {
      body.system = system;
    }
    if (tools.length > 0) {
      body.tools = tools.map(t => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      }));
    }

    const response = await this.postStream('/messages', body);
    // Use mutable object for streaming tool call accumulation
    let currentToolCall: { id: string; name: string; arguments: Record<string, unknown> } | null = null;
    let currentToolCallId: ToolCallId | null = null;

    for await (const chunk of response) {
      if (chunk.type === 'message_start') {
        // Message started
      } else if (chunk.type === 'content_block_start') {
        if (chunk.content_block?.type === 'tool_use') {
          currentToolCall = {
            id: chunk.content_block.id ?? '',
            name: chunk.content_block.name ?? '',
            arguments: {},
          };
          currentToolCallId = chunk.content_block.id ?? '';
        }
      } else if (chunk.type === 'content_block_delta') {
        if (chunk.delta?.type === 'text_delta' && chunk.delta.text) {
          yield { type: 'content', text: chunk.delta.text };
        } else if (chunk.delta?.type === 'input_json_delta' && chunk.delta.partial_json) {
          if (currentToolCall) {
            try {
              const partial = JSON.parse(chunk.delta.partial_json);
              currentToolCall.arguments = { ...currentToolCall.arguments, ...partial };
            } catch {
              // Ignore partial JSON parse errors
            }
          }
        }
      } else if (chunk.type === 'content_block_stop') {
        if (currentToolCall && currentToolCallId) {
          yield {
            type: 'tool_call',
            toolCall: {
              id: currentToolCallId,
              name: currentToolCall.name ?? '',
              arguments: currentToolCall.arguments ?? {},
            },
          };
          currentToolCall = null;
          currentToolCallId = null;
        }
      } else if (chunk.type === 'message_delta') {
        if (chunk.usage) {
          yield {
            type: 'usage',
            usage: {
              inputTokens: chunk.usage.input_tokens ?? 0,
              outputTokens: chunk.usage.output_tokens ?? 0,
            },
          };
        }
      } else if (chunk.type === 'error') {
        yield { type: 'error', error: new Error(chunk.error?.message ?? 'Unknown error') };
      }
    }
  }

  private formatMessages(messages: readonly Message[]): { system: string; chatMessages: Array<{ role: string; content: string }> } {
    let system = '';
    const chatMessages: Array<{ role: string; content: string }> = [];

    for (const m of messages) {
      if (m.role === 'system') {
        system += `${m.content}\n`;
      } else {
        const role = m.role === 'user' ? 'user' : 'assistant';
        chatMessages.push({ role, content: m.content });
      }
    }

    return { system: system.trim(), chatMessages };
  }

  private async post(endpoint: string, body: Record<string, unknown>): Promise<any> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await fetch(`${this.baseUrl}${endpoint}`, {
        method: 'POST',
        headers: {
          'x-api-key': this.apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'Content-Type': 'application/json',
          ...this.extraHeaders,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Anthropic API error (${response.status}): ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error('Request timeout');
      }
      throw error;
    }
  }

  private async postStream(endpoint: string, body: Record<string, unknown>): Promise<AsyncIterable<any>> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await fetch(`${this.baseUrl}${endpoint}`, {
        method: 'POST',
        headers: {
          'x-api-key': this.apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'Content-Type': 'application/json',
          ...this.extraHeaders,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Anthropic API error (${response.status}): ${errorText}`);
      }

      return this.parseSSEStream(response.body!);
    } catch (error) {
      clearTimeout(timeoutId);
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error('Request timeout');
      }
      throw error;
    }
  }

  private async *parseSSEStream(body: ReadableStream): AsyncIterable<any> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = line.slice(6);
            if (data === '[DONE]') continue;
            try {
              yield JSON.parse(data);
            } catch {
              // Ignore parse errors
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  private parseResponse(response: any, model: string): ModelResponse {
    let content = '';
    const toolCalls: ToolCall[] = [];

    for (const block of response.content ?? []) {
      if (block.type === 'text') {
        content += block.text ?? '';
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id ?? '',
          name: block.name ?? '',
          arguments: block.input ?? {},
        });
      }
    }

    const stopReason = response.stop_reason === 'end_turn' ? 'end_turn'
      : response.stop_reason === 'max_tokens' ? 'max_tokens'
      : response.stop_reason === 'tool_use' ? 'tool_use'
      : 'error';

    return {
      content,
      toolCalls,
      usage: response.usage ? {
        inputTokens: response.usage.input_tokens ?? 0,
        outputTokens: response.usage.output_tokens ?? 0,
      } : undefined,
      stopReason,
      model: model as any,
    };
  }
}