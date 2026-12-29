/**
 * Anthropic Messages API adapter.
 */

import { z } from 'zod';
import type { Message, ToolCallId } from '../../domain/contracts.js';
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
import { anthropicStopReason } from '../stop-reason.js';
import {
  describeIssues,
  invalidResponse,
  parseModelResponse,
  parseProviderBody,
  parseStreamChunk,
} from '../validate.js';

const DEFAULT_BASE_URL = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 4096;

/** A content block in the Anthropic Messages API wire format. */
type AnthropicContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'tool_use';
      readonly id: string;
      readonly name: string;
      readonly input: Readonly<Record<string, unknown>>;
    }
  | { readonly type: 'tool_result'; readonly tool_use_id: string; readonly content: string };

/**
 * A block of the content of the Anthropic Messages API.
 *
 * The blocks that CHAD reads carry the fields they need: a text block
 * without its text is a malformed answer, and not an empty answer. The
 * blocks that CHAD does not know are accepted: the API adds them, and
 * refusing them would refuse the answers of the models that use them.
 */
const AnthropicBlockSchema = z
  .object({
    type: z.string(),
    text: z.string().optional(),
    id: z.string().optional(),
    name: z.string().optional(),
    input: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((block, ctx) => {
    if (block.type === 'text' && block.text === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'a text block must carry its text',
      });
    }

    if (block.type === 'tool_use') {
      if (block.id === undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'a call of a tool must carry its identifier',
        });
      }
      if (block.name === undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'a call of a tool must carry its name',
        });
      }
    }
  });

/**
 * The shape of the answer of the Anthropic Messages API.
 *
 * The shape belongs to the provider, and not to the domain: it is parsed
 * before the answer becomes the contract of the domain.
 */
const AnthropicResponseSchema = z.object({
  content: z.array(AnthropicBlockSchema).optional(),
  stop_reason: z.string().nullable().optional(),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
    })
    .optional(),
});

/**
 * The shape of an event of the stream of the Anthropic Messages API.
 *
 * The shape belongs to the provider, and not to the domain: it is checked
 * before the event is read field by field.
 *
 * The events that CHAD reads carry the fields they need: a delta without
 * its type says nothing about what it carries, and it is refused.
 */
const AnthropicStreamEventSchema = z
  .object({
    type: z.string(),
    content_block: z
      .object({
        type: z.string().optional(),
        id: z.string().optional(),
        name: z.string().optional(),
      })
      .optional(),
    delta: z
      .object({
        type: z.string().optional(),
        text: z.string().optional(),
        partial_json: z.string().optional(),
        stop_reason: z.string().optional(),
      })
      .optional(),
    usage: z
      .object({
        input_tokens: z.number().optional(),
        output_tokens: z.number().optional(),
      })
      .optional(),
    error: z
      .object({
        message: z.string().optional(),
      })
      .optional(),
  })
  .superRefine((event, ctx) => {
    if (event.type === 'content_block_delta' && event.delta?.type === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'a delta must carry its type',
      });
    }

    if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
      if (event.content_block.id === undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'a call of a tool must carry its identifier',
        });
      }
      if (event.content_block.name === undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'a call of a tool must carry its name',
        });
      }
    }
  });

interface AnthropicMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string | AnthropicContentBlock[];
}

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

  async request(
    model: string,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): Promise<ModelResponse> {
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
      body.tools = tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      }));
    }

    const response = await this.post('/messages', body);
    return this.parseResponse(response, model);
  }

  async *streamRequest(
    model: string,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): AsyncIterable<StreamChunk> {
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
      body.tools = tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      }));
    }

    const response = await this.postStream('/messages', body);
    // Accumulate the raw JSON fragments: each fragment is only a part of the
    // final JSON document, so it cannot be parsed on its own.
    let currentToolCall: { id: string; name: string; argumentsText: string } | null = null;
    let currentToolCallId: ToolCallId | null = null;

    try {
      for await (const raw of response) {
        // The event is checked with the shape of the provider before it is
        // read field by field: an event of another shape is refused.
        const chunk = parseProviderBody(this.name, AnthropicStreamEventSchema, raw);

        if (chunk.type === 'message_start') {
          // Message started
        } else if (chunk.type === 'content_block_start') {
          if (chunk.content_block?.type === 'tool_use') {
            currentToolCall = {
              id: chunk.content_block.id ?? '',
              name: chunk.content_block.name ?? '',
              argumentsText: '',
            };
            currentToolCallId = chunk.content_block.id ?? '';
          }
        } else if (chunk.type === 'content_block_delta') {
          if (chunk.delta?.type === 'text_delta' && chunk.delta.text) {
            yield parseStreamChunk(this.name, { type: 'content', text: chunk.delta.text });
          } else if (chunk.delta?.type === 'input_json_delta' && chunk.delta.partial_json) {
            if (currentToolCall) {
              currentToolCall.argumentsText += chunk.delta.partial_json;
            }
          }
        } else if (chunk.type === 'content_block_stop') {
          if (currentToolCall && currentToolCallId) {
            const name = currentToolCall.name ?? '';
            const parsed = parseJsonObjectStrict(currentToolCall.argumentsText);

            if (!parsed) {
              // The arguments are not valid JSON: the call is refused by the
              // runtime instead of running the tool with empty arguments.
              yield parseStreamChunk(this.name, {
                type: 'tool_call',
                toolCall: {
                  id: currentToolCallId,
                  name,
                  arguments: {},
                  error: `Invalid tool arguments for '${name}': the streamed arguments are not valid JSON`,
                },
              });
            } else {
              yield parseStreamChunk(this.name, {
                type: 'tool_call',
                toolCall: {
                  id: currentToolCallId,
                  name,
                  arguments: parsed,
                },
              });
            }
            currentToolCall = null;
            currentToolCallId = null;
          }
        } else if (chunk.type === 'message_delta') {
          // The reason why the message ends is part of the answer: a
          // message that was cut by the limit of the tokens is not a
          // finished answer.
          const stopReason = chunk.delta?.stop_reason;
          if (stopReason) {
            yield parseStreamChunk(this.name, {
              type: 'stop_reason',
              stopReason: anthropicStopReason(stopReason),
            });
          }

          if (chunk.usage) {
            yield parseStreamChunk(this.name, {
              type: 'usage',
              usage: {
                inputTokens: chunk.usage.input_tokens ?? 0,
                outputTokens: chunk.usage.output_tokens ?? 0,
              },
            });
          }
        } else if (chunk.type === 'error') {
          yield parseStreamChunk(this.name, {
            type: 'error',
            error: new Error(chunk.error?.message ?? 'Unknown error'),
          });
        }
      }
    } catch (error) {
      // The connection can break in the middle of the answer: the failure
      // is normalized like every other failure of the provider.
      throw providerStreamError(this.name, error instanceof Error ? error : undefined);
    }
  }

  /**
   * Convert the neutral message history into Anthropic's wire format.
   *
   * Anthropic requires tool calls to be replayed as `tool_use` content blocks
   * on the assistant turn, and tool results as `tool_result` blocks on the
   * following user turn. Plain text roles lose that pairing, so the blocks
   * are rebuilt here.
   */
  private formatMessages(messages: readonly Message[]): {
    system: string;
    chatMessages: AnthropicMessage[];
  } {
    let system = '';
    const chatMessages: AnthropicMessage[] = [];

    for (const m of messages) {
      if (m.role === 'system') {
        system += `${m.content}\n`;
        continue;
      }

      if (m.role === 'tool') {
        // Tool results are sent as a user turn holding `tool_result` blocks.
        const block: AnthropicContentBlock = {
          type: 'tool_result',
          tool_use_id: m.toolCallId ?? '',
          content: m.content,
        };
        const previous = chatMessages.at(-1);
        if (previous?.role === 'user' && Array.isArray(previous.content)) {
          previous.content.push(block);
        } else {
          chatMessages.push({ role: 'user', content: [block] });
        }
        continue;
      }

      if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
        const blocks: AnthropicContentBlock[] = [];
        if (m.content) {
          blocks.push({ type: 'text', text: m.content });
        }
        for (const call of m.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: call.id,
            name: call.name,
            input: call.arguments,
          });
        }
        chatMessages.push({ role: 'assistant', content: blocks });
        continue;
      }

      chatMessages.push({
        role: m.role === 'user' ? 'user' : 'assistant',
        content: m.content,
      });
    }

    return { system: system.trim(), chatMessages };
  }

  private async post(endpoint: string, body: Record<string, unknown>): Promise<any> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${endpoint}`, {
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
          'x-api-key': this.apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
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
    const body = AnthropicResponseSchema.safeParse(response);
    if (!body.success) {
      throw invalidResponse(this.name, describeIssues(body.error));
    }

    let content = '';
    const toolCalls: ToolCall[] = [];

    for (const block of body.data.content ?? []) {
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

    const stopReason = anthropicStopReason(body.data.stop_reason ?? '');

    return parseModelResponse(this.name, {
      content,
      toolCalls,
      usage: body.data.usage
        ? {
            inputTokens: body.data.usage.input_tokens ?? 0,
            outputTokens: body.data.usage.output_tokens ?? 0,
          }
        : undefined,
      stopReason,
      model,
    });
  }
}
