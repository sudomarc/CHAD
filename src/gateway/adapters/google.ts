/**
 * Google Gemini generateContent API adapter.
 */

import { z } from 'zod';
import type { Message } from '../../domain/contracts.js';
import { redact } from '../../security/redaction.js';
import type {
  ModelResponse,
  Provider,
  ProviderCapabilities,
  ProviderConfig,
  StreamChunk,
  ToolSchema,
} from '../contracts.js';
import {
  parseJsonBody,
  providerErrorFrom,
  providerErrorFromStatus,
  providerStreamError,
} from '../errors.js';
import { googleStopReason } from '../stop-reason.js';
import {
  describeIssues,
  invalidResponse,
  parseModelResponse,
  parseProviderBody,
  parseStreamChunk,
} from '../validate.js';

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * The shape of the answer of the Gemini generateContent API.
 *
 * The shape belongs to the provider, and not to the domain: it is parsed
 * before the answer becomes the contract of the domain.
 *
 * An answer carries candidates or a usage: a body that carries neither
 * is not an answer, and it is refused.
 */
const GoogleResponseSchema = z
  .object({
    candidates: z
      .array(
        z.object({
          content: z
            .object({
              parts: z
                .array(
                  z.object({
                    text: z.string().optional(),
                    functionCall: z
                      .object({
                        name: z.string(),
                        args: z.record(z.string(), z.unknown()).optional(),
                      })
                      .optional(),
                  })
                )
                .optional(),
            })
            .optional(),
          finishReason: z.string().nullable().optional(),
        })
      )
      .optional(),
    usageMetadata: z
      .object({
        promptTokenCount: z.number().optional(),
        candidatesTokenCount: z.number().optional(),
      })
      .optional(),
  })
  .refine((answer) => answer.candidates !== undefined || answer.usageMetadata !== undefined, {
    message: 'the answer carries neither a candidate nor a usage',
  });

export class GoogleProvider implements Provider {
  readonly name = 'google' as const;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeout: number;
  private readonly extraHeaders: Readonly<Record<string, string>>;

  constructor(config: ProviderConfig) {
    if (!config.apiKey) {
      throw new Error('Google API key is required (GOOGLE_API_KEY)');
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
      maxTokens: 8192,
      contextWindow: 1000000, // 1M for Gemini 1.5
    };
  }

  async request(
    model: string,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): Promise<ModelResponse> {
    const { contents, systemInstruction } = this.formatMessages(messages);
    const body: Record<string, unknown> = { contents };

    if (systemInstruction) {
      body.system_instruction = { parts: [{ text: systemInstruction }] };
    }

    if (tools.length > 0) {
      body.tools = [
        {
          function_declarations: tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.inputSchema,
          })),
        },
      ];
    }

    const response = await this.post(`/models/${model}:generateContent`, body);
    return this.parseResponse(response, model);
  }

  async *streamRequest(
    model: string,
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): AsyncIterable<StreamChunk> {
    const { contents, systemInstruction } = this.formatMessages(messages);
    const body: Record<string, unknown> = { contents };

    if (systemInstruction) {
      body.system_instruction = { parts: [{ text: systemInstruction }] };
    }

    if (tools.length > 0) {
      body.tools = [
        {
          function_declarations: tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.inputSchema,
          })),
        },
      ];
    }

    const stream = await this.postStream(`/models/${model}:streamGenerateContent`, body);

    try {
      for await (const raw of stream) {
        // The fragment is checked with the shape of the provider before it
        // is read field by field: a fragment of another shape is refused.
        const chunk = parseProviderBody(this.name, GoogleResponseSchema, raw);
        const candidate = chunk.candidates?.[0];

        if (candidate?.content?.parts) {
          for (const part of candidate.content.parts) {
            if (part.text) {
              yield parseStreamChunk(this.name, { type: 'content', text: part.text });
            } else if (part.functionCall) {
              yield parseStreamChunk(this.name, {
                type: 'tool_call',
                toolCall: {
                  id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
                  name: part.functionCall.name,
                  arguments: part.functionCall.args ?? {},
                },
              });
            }
          }
        }

        if (candidate?.finishReason) {
          // The reason why the stream ends is part of the answer: a
          // stream that was cut by the limit of the tokens is not a
          // finished answer.
          yield parseStreamChunk(this.name, {
            type: 'stop_reason',
            stopReason: googleStopReason(candidate.finishReason),
          });
        }

        // The usage can come with the last fragment, and it can come
        // alone: a fragment that carries no candidate carries the usage.
        if (chunk.usageMetadata) {
          yield parseStreamChunk(this.name, {
            type: 'usage',
            usage: {
              inputTokens: chunk.usageMetadata.promptTokenCount ?? 0,
              outputTokens: chunk.usageMetadata.candidatesTokenCount ?? 0,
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

  /**
   * Convert the neutral message history into the Gemini `contents` format.
   *
   * Gemini pairs a model turn containing `functionCall` parts with a user
   * turn containing the matching `function_response` parts. The response
   * must repeat the function name, so the names are collected from the
   * assistant turns while the history is walked. The results of one batch
   * share a single turn, in call order.
   */
  private formatMessages(messages: readonly Message[]): {
    contents: any[];
    systemInstruction?: string;
  } {
    let systemInstruction = '';
    const contents: any[] = [];
    /** Function name for every tool call id seen so far. */
    const functionNames = new Map<string, string>();
    /** Whether the last content is a turn of tool results. */
    let lastWasToolResult = false;

    for (const m of messages) {
      if (m.role === 'system') {
        systemInstruction += `${m.content}\n`;
        continue;
      }

      if (m.role === 'tool') {
        const name = m.toolCallId ? (functionNames.get(m.toolCallId) ?? '') : '';
        const part = {
          function_response: {
            name,
            response: { content: m.content },
          },
        };

        const previous = lastWasToolResult ? contents.at(-1) : undefined;
        if (previous) {
          previous.parts.push(part);
        } else {
          contents.push({ role: 'user', parts: [part] });
          lastWasToolResult = true;
        }
        continue;
      }

      if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
        const parts: any[] = [];
        if (m.content) {
          parts.push({ text: m.content });
        }
        for (const call of m.toolCalls) {
          functionNames.set(call.id, call.name);
          parts.push({ functionCall: { name: call.name, args: call.arguments } });
        }
        contents.push({ role: 'model', parts });
        lastWasToolResult = false;
        continue;
      }

      const role = m.role === 'user' ? 'user' : 'model';
      contents.push({
        role,
        parts: [{ text: m.content }],
      });
      lastWasToolResult = false;
    }

    return {
      contents,
      systemInstruction: systemInstruction.trim() || undefined,
    };
  }

  private async post(endpoint: string, body: Record<string, unknown>): Promise<any> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${endpoint}?key=${this.apiKey}`, {
        method: 'POST',
        headers: {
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
      response = await fetch(`${this.baseUrl}${endpoint}?key=${this.apiKey}`, {
        method: 'POST',
        headers: {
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
    const body = GoogleResponseSchema.safeParse(response);
    if (!body.success) {
      throw invalidResponse(this.name, describeIssues(body.error));
    }

    const candidate = body.data.candidates?.[0];
    if (!candidate) {
      throw invalidResponse(this.name, 'the answer holds no candidate');
    }

    let content = '';
    const toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];

    for (const part of candidate.content?.parts ?? []) {
      if (part.text) {
        content += part.text;
      } else if (part.functionCall) {
        toolCalls.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          name: part.functionCall.name,
          arguments: part.functionCall.args ?? {},
        });
      }
    }

    const stopReason = googleStopReason(candidate.finishReason ?? '');

    return parseModelResponse(this.name, {
      content,
      toolCalls,
      usage: body.data.usageMetadata
        ? {
            inputTokens: body.data.usageMetadata.promptTokenCount ?? 0,
            outputTokens: body.data.usageMetadata.candidatesTokenCount ?? 0,
          }
        : undefined,
      stopReason,
      model,
    });
  }
}
