/**
 * Google Gemini generateContent API adapter.
 */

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

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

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

    for await (const chunk of stream) {
      const candidate = chunk.candidates?.[0];
      if (!candidate) continue;

      if (candidate.content?.parts) {
        for (const part of candidate.content.parts) {
          if (part.text) {
            yield { type: 'content', text: part.text };
          } else if (part.functionCall) {
            yield {
              type: 'tool_call',
              toolCall: {
                id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
                name: part.functionCall.name,
                arguments: part.functionCall.args ?? {},
              },
            };
          }
        }
      }

      if (candidate.finishReason) {
        if (chunk.usageMetadata) {
          yield {
            type: 'usage',
            usage: {
              inputTokens: chunk.usageMetadata.promptTokenCount ?? 0,
              outputTokens: chunk.usageMetadata.candidatesTokenCount ?? 0,
            },
          };
        }
      }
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

    try {
      const response = await fetch(`${this.baseUrl}${endpoint}?key=${this.apiKey}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.extraHeaders,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = redact(await response.text(), this.apiKey);
        throw new Error(`Google API error (${response.status}): ${errorText}`);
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

  private async postStream(
    endpoint: string,
    body: Record<string, unknown>
  ): Promise<AsyncIterable<any>> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await fetch(`${this.baseUrl}${endpoint}?key=${this.apiKey}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.extraHeaders,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = redact(await response.text(), this.apiKey);
        throw new Error(`Google API error (${response.status}): ${errorText}`);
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
    const candidate = response.candidates?.[0];
    if (!candidate) {
      return { content: '', toolCalls: [], stopReason: 'error', model: model as any };
    }

    let content = '';
    const toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];

    if (candidate.content?.parts) {
      for (const part of candidate.content.parts) {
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
    }

    const stopReason =
      candidate.finishReason === 'STOP'
        ? 'end_turn'
        : candidate.finishReason === 'MAX_TOKENS'
          ? 'max_tokens'
          : candidate.finishReason === 'FUNCTION_CALL'
            ? 'tool_use'
            : 'error';

    return {
      content,
      toolCalls,
      usage: response.usageMetadata
        ? {
            inputTokens: response.usageMetadata.promptTokenCount ?? 0,
            outputTokens: response.usageMetadata.candidatesTokenCount ?? 0,
          }
        : undefined,
      stopReason,
      model: model as any,
    };
  }
}
