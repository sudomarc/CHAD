/**
 * OpenAI Chat Completions API adapter (also used for NVIDIA, LapisLLM, and other OpenAI-compatible APIs).
 */

import type { Message } from '../../domain/contracts.js';
import { redact } from '../../security/redaction.js';
import type {
  ModelResponse,
  Provider,
  ProviderCapabilities,
  ProviderConfig,
  StreamChunk,
  ToolCall,
  ToolSchema,
} from '../contracts.js';
import {
  parseJsonBody,
  providerErrorFrom,
  providerErrorFromStatus,
  providerStreamError,
} from '../errors.js';
import { parseJsonObjectStrict } from '../json.js';
import { openAiStopReason } from '../stop-reason.js';
import {
  describeIssues,
  invalidResponse,
  parseModelResponse,
  parseProviderBody,
  parseStreamChunk,
} from '../validate.js';
import { OpenAIResponseSchema, OpenAIStreamChunkSchema } from './openai-shape.js';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

export class OpenAIProvider implements Provider {
  readonly name = 'openai' as const;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeout: number;
  private readonly extraHeaders: Readonly<Record<string, string>>;

  constructor(config: ProviderConfig) {
    if (!config.apiKey) {
      throw new Error('OpenAI API key is required (OPENAI_API_KEY)');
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
      structuredOutput: true,
      maxTokens: 4096,
      contextWindow: 128000, // Varies by model
    };
  }

  async request(
    model: string,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): Promise<ModelResponse> {
    const body: Record<string, unknown> = {
      model,
      messages: this.formatMessages(messages),
      stream: false,
    };

    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        },
      }));
    }

    const response = await this.post('/chat/completions', body);
    return this.parseResponse(response, model);
  }

  async *streamRequest(
    model: string,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): AsyncIterable<StreamChunk> {
    const body: Record<string, unknown> = {
      model,
      messages: this.formatMessages(messages),
      stream: true,
    };

    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        },
      }));
    }

    const stream = await this.postStream('/chat/completions', body);
    // The provider streams tool arguments as raw JSON fragments. Every
    // fragment belongs to the call at its `index`; the identifier is only
    // sent with the first fragment of a call, so it is remembered per index.
    const toolCallIds = new Map<number, string>();

    try {
      for await (const raw of stream) {
        // The fragment is checked with the shape of the provider before it
        // is read field by field: a fragment of another shape is refused.
        const chunk = parseProviderBody(this.name, OpenAIStreamChunkSchema, raw);
        const choice = chunk.choices?.[0];

        if (choice?.delta?.content) {
          yield parseStreamChunk(this.name, { type: 'content', text: choice.delta.content });
        }

        if (choice?.delta?.tool_calls) {
          for (const toolCall of choice.delta.tool_calls) {
            const index = toolCall.index ?? 0;
            const name = toolCall.function?.name ?? '';
            const argumentsDelta = toolCall.function?.arguments ?? '';

            if (toolCall.id) {
              toolCallIds.set(index, toolCall.id);
            }

            const id = toolCall.id || toolCallIds.get(index) || '';
            if (!id) {
              continue;
            }

            yield parseStreamChunk(this.name, {
              type: 'tool_call_delta',
              toolCallId: id,
              partial: name ? { name } : {},
              argumentsDelta,
            });
          }
        }

        if (choice?.finish_reason) {
          // The reason why the stream ends is part of the answer: a
          // stream that was cut by the limit of the tokens is not a
          // finished answer.
          yield parseStreamChunk(this.name, {
            type: 'stop_reason',
            stopReason: openAiStopReason(choice.finish_reason),
          });
        }

        // The usage can come with the last fragment, and it can come
        // alone: a fragment that carries no choice carries the usage.
        if (chunk.usage) {
          yield parseStreamChunk(this.name, {
            type: 'usage',
            usage: {
              inputTokens: chunk.usage.prompt_tokens ?? 0,
              outputTokens: chunk.usage.completion_tokens ?? 0,
            },
          });
        }
      }
    } catch (error) {
      // The connection can break in the middle of the answer: the failure
      // is normalized like every other failure of the provider.
      throw providerStreamError(this.name, error instanceof Error ? error : undefined);
    }
  }

  private formatMessages(
    messages: readonly Message[]
  ): Array<{ role: string; content: string; tool_calls?: any[]; tool_call_id?: string }> {
    return messages.map((m) => {
      if (m.role === 'tool') {
        return {
          role: 'tool',
          content: m.content,
          tool_call_id: m.toolCallId,
        };
      }
      if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
        return {
          role: 'assistant',
          content: m.content,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments),
            },
          })),
        };
      }
      return {
        role: m.role,
        content: m.content,
      };
    });
  }

  private async post(endpoint: string, body: Record<string, unknown>): Promise<any> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${endpoint}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          ...this.extraHeaders,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timeoutId);
      throw providerErrorFrom(this.name, error);
    }
    // The timeout stays armed while the body is read: a provider that
    // sends its headers and then stalls must not hang the run.
    try {
      if (!response.ok) {
        const errorText = redact(await response.text(), this.apiKey);
        throw providerErrorFromStatus(this.name, response.status, errorText);
      }

      // The body of the answer is read outside of the failure of the
      // transport: a body that is not valid JSON is a failure of the
      // answer, and not a failure of the network.
      return parseJsonBody(this.name, await this.readBody(response));
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /** Read the body of an answer, with the failure of the transport. */
  private async readBody(response: Response): Promise<string> {
    try {
      return await response.text();
    } catch (error) {
      throw providerErrorFrom(this.name, error);
    }
  }

  private async postStream(
    endpoint: string,
    body: Record<string, unknown>
  ): Promise<AsyncIterable<any>> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${endpoint}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          ...this.extraHeaders,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timeoutId);
      throw providerErrorFrom(this.name, error);
    }
    if (!response.ok) {
      try {
        const errorText = redact(await response.text(), this.apiKey);
        throw providerErrorFromStatus(this.name, response.status, errorText);
      } finally {
        clearTimeout(timeoutId);
      }
    }

    // The stream carries its own idle timeout from here.
    clearTimeout(timeoutId);
    return this.parseSSEStream(response.body!, controller);
  }

  private async *parseSSEStream(
    body: ReadableStream,
    controller?: AbortController
  ): AsyncIterable<any> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    // A stream that stalls is aborted after the timeout without a chunk:
    // the headers arriving is not the answer arriving.
    let idleId = setTimeout(() => controller?.abort(), this.timeout);

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        clearTimeout(idleId);
        idleId = setTimeout(() => controller?.abort(), this.timeout);
        if (buffer.length > 1_000_000) {
          throw new Error('The stream of the provider holds a line that is too large');
        }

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
      clearTimeout(idleId);
      reader.releaseLock();
    }
  }

  private parseResponse(response: unknown, model: string): ModelResponse {
    // The shape of the answer belongs to the provider: it is parsed
    // before it becomes the contract of the domain. An answer that does
    // not match the shape is refused.
    const body = OpenAIResponseSchema.safeParse(response);
    if (!body.success) {
      throw invalidResponse(this.name, describeIssues(body.error));
    }

    const choice = body.data.choices?.[0];
    if (!choice) {
      throw invalidResponse(this.name, 'the answer holds no choice');
    }

    const message = choice.message;
    const content = message?.content ?? '';
    const toolCalls: ToolCall[] = [];

    for (const tc of message?.tool_calls ?? []) {
      const parsed = parseJsonObjectStrict(tc.function.arguments);
      if (!parsed) {
        // The arguments are not valid JSON: the call is refused by the
        // runtime instead of running the tool with empty arguments.
        toolCalls.push({
          id: tc.id ?? '',
          name: tc.function.name,
          arguments: {},
          error: `Invalid tool arguments for '${tc.function.name}': the arguments are not valid JSON`,
        });
        continue;
      }
      toolCalls.push({
        id: tc.id ?? '',
        name: tc.function.name,
        arguments: parsed,
      });
    }

    const stopReason = openAiStopReason(choice.finish_reason ?? '');

    return parseModelResponse(this.name, {
      content,
      toolCalls,
      usage: body.data.usage
        ? {
            inputTokens: body.data.usage.prompt_tokens ?? 0,
            outputTokens: body.data.usage.completion_tokens ?? 0,
          }
        : undefined,
      stopReason,
      model,
    });
  }
}
