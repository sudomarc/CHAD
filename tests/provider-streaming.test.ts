/**
 * Provider streaming: SSE parsing and tool call accumulation.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnthropicProvider } from '../src/gateway/adapters/anthropic.js';
import { GoogleProvider } from '../src/gateway/adapters/google.js';
import { OpenAIProvider } from '../src/gateway/adapters/openai.js';
import type { StreamChunk } from '../src/gateway/contracts.js';
import { ProviderRegistryImpl } from '../src/gateway/registry.js';

function sseResponse(lines: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const line of lines) {
        controller.enqueue(encoder.encode(`${line}\n`));
      }
      controller.close();
    },
  });

  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the error of a provider', () => {
  it('does not repeat the key of the provider', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: { message: 'Incorrect API key provided: sk-test-**cret' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        )
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider({ apiKey: 'sk-test-secret' });

    const error = await provider
      .request('gpt-test', [{ id: 'm1', role: 'user', content: 'hi' }], [])
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('sk-test');
    expect((error as Error).message).toContain('[REDACTED]');
  });
});

describe('OpenAIProvider streaming', () => {
  it('emits content chunks and raw tool call fragments', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"Hel"}}]}',
        'data: {"choices":[{"delta":{"content":"lo"}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","function":{"name":"read","arguments":"{\\"pa"}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"a.txt\\"}"}}]}}]}',
        'data: [DONE]',
      ])
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider({ apiKey: 'test-key' });
    const chunks = await collect(
      provider.streamRequest('gpt-test', [{ id: 'm1', role: 'user', content: 'hi' }], [])
    );

    const content = chunks
      .filter((chunk) => chunk.type === 'content')
      .map((chunk) => (chunk.type === 'content' ? chunk.text : ''))
      .join('');
    expect(content).toBe('Hello');

    const deltas = chunks.filter((chunk) => chunk.type === 'tool_call_delta');
    expect(deltas).toHaveLength(2);
    expect(deltas[0]).toMatchObject({ toolCallId: 'call-1', partial: { name: 'read' } });
    expect(deltas[0]?.type === 'tool_call_delta' ? deltas[0].argumentsDelta : '').toBe('{"pa');
    expect(deltas[1]?.type === 'tool_call_delta' ? deltas[1].argumentsDelta : '').toBe(
      'th":"a.txt"}'
    );
  });

  it('reports API errors without throwing on malformed payloads', async () => {
    const fetchMock = vi.fn(async () => new Response('nope', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider({ apiKey: 'test-key' });

    await expect(
      provider.request('gpt-test', [{ id: 'm1', role: 'user', content: 'hi' }], [])
    ).rejects.toThrow(/401/);
  });

  it('refuses a tool call whose arguments are not valid JSON', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '',
                  tool_calls: [{ id: 'call-1', function: { name: 'read', arguments: '{"path":' } }],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider({ apiKey: 'test-key' });
    const response = await provider.request(
      'gpt-test',
      [{ id: 'm1', role: 'user', content: 'hi' }],
      []
    );

    expect(response.toolCalls).toHaveLength(1);
    expect(response.toolCalls[0]?.error).toMatch(/not valid JSON/);
  });

  it('carries the reason why the stream stopped', async () => {
    // A stream that was cut by the limit of the tokens is not a finished
    // answer: the reason must travel with the stream.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"Hel"}}]}',
        'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
        'data: [DONE]',
      ])
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider({ apiKey: 'test-key' });
    const chunks = await collect(
      provider.streamRequest('gpt-test', [{ id: 'm1', role: 'user', content: 'hi' }], [])
    );

    const stop = chunks.find((chunk) => chunk.type === 'stop_reason');
    expect(stop).toMatchObject({ stopReason: 'max_tokens' });
  });
});

describe('AnthropicProvider streaming', () => {
  it('accumulates partial JSON tool arguments before parsing them', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"content_block_start","content_block":{"type":"tool_use","id":"tool-1","name":"read"}}',
        'data: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{\\"path\\":"}}',
        'data: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"\\"a.txt\\"}"}}',
        'data: {"type":"content_block_stop"}',
        'data: {"type":"message_delta","usage":{"input_tokens":11,"output_tokens":5}}',
      ])
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider({ apiKey: 'test-key' });
    const chunks = await collect(
      provider.streamRequest('claude-test', [{ id: 'm1', role: 'user', content: 'hi' }], [])
    );

    const toolCall = chunks.find((chunk) => chunk.type === 'tool_call');
    expect(toolCall).toBeDefined();
    if (toolCall?.type === 'tool_call') {
      expect(toolCall.toolCall.id).toBe('tool-1');
      expect(toolCall.toolCall.name).toBe('read');
      expect(toolCall.toolCall.arguments).toEqual({ path: 'a.txt' });
    }

    const usage = chunks.find((chunk) => chunk.type === 'usage');
    expect(usage).toMatchObject({ usage: { inputTokens: 11, outputTokens: 5 } });
  });

  it('refuses a tool call whose streamed arguments are not valid JSON', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"content_block_start","content_block":{"type":"tool_use","id":"tool-1","name":"read"}}',
        'data: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{\\"path\\":"}}',
        'data: {"type":"content_block_stop"}',
      ])
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider({ apiKey: 'test-key' });
    const chunks = await collect(
      provider.streamRequest('claude-test', [{ id: 'm1', role: 'user', content: 'hi' }], [])
    );

    const toolCall = chunks.find((chunk) => chunk.type === 'tool_call');
    expect(toolCall).toBeDefined();
    if (toolCall?.type === 'tool_call') {
      expect(toolCall.toolCall.error).toMatch(/not valid JSON/);
      expect(toolCall.toolCall.arguments).toEqual({});
    }
  });

  it('carries the reason why the stream stopped', async () => {
    // A message that was cut by the limit of the tokens is not a finished
    // answer: the reason must travel with the stream.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}',
        'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"input_tokens":11,"output_tokens":5}}',
      ])
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider({ apiKey: 'test-key' });
    const chunks = await collect(
      provider.streamRequest('claude-test', [{ id: 'm1', role: 'user', content: 'hi' }], [])
    );

    const stop = chunks.find((chunk) => chunk.type === 'stop_reason');
    expect(stop).toMatchObject({ stopReason: 'max_tokens' });
  });
});

describe('AnthropicProvider message formatting', () => {
  it('replays tool calls and tool results as Anthropic content blocks', async () => {
    let requestBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'done' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider({ apiKey: 'test-key' });
    await provider.request(
      'claude-test',
      [
        { id: 'm1', role: 'system', content: 'You are CHAD.' },
        { id: 'm2', role: 'user', content: 'read the file' },
        {
          id: 'm3',
          role: 'assistant',
          content: 'reading it',
          toolCalls: [{ id: 'tool-1', name: 'read', arguments: { path: 'a.txt' } }],
        },
        { id: 'm4', role: 'tool', content: 'file contents', toolCallId: 'tool-1' },
      ],
      []
    );

    expect(requestBody?.system).toBe('You are CHAD.');
    expect(requestBody?.messages).toEqual([
      { role: 'user', content: 'read the file' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'reading it' },
          { type: 'tool_use', id: 'tool-1', name: 'read', input: { path: 'a.txt' } },
        ],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'file contents' }],
      },
    ]);
  });

  it('keeps a user turn first so the request is accepted', async () => {
    let requestBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider({ apiKey: 'test-key' });
    await provider.request(
      'claude-test',
      [
        { id: 'm1', role: 'system', content: 'You are CHAD.' },
        { id: 'm2', role: 'user', content: 'hello' },
      ],
      []
    );

    const messages = requestBody?.messages as Array<{ role: string }>;
    expect(messages[0]?.role).toBe('user');
  });
});

describe('GoogleProvider message formatting', () => {
  it('replays tool calls and tool results with matching function names', async () => {
    let requestBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new GoogleProvider({ apiKey: 'test-key' });
    await provider.request(
      'gemini-test',
      [
        { id: 'm1', role: 'system', content: 'You are CHAD.' },
        { id: 'm2', role: 'user', content: 'read the file' },
        {
          id: 'm3',
          role: 'assistant',
          content: 'reading it',
          toolCalls: [{ id: 'tool-1', name: 'read', arguments: { path: 'a.txt' } }],
        },
        { id: 'm4', role: 'tool', content: 'file contents', toolCallId: 'tool-1' },
      ],
      []
    );

    expect(requestBody?.system_instruction).toEqual({ parts: [{ text: 'You are CHAD.' }] });
    expect(requestBody?.contents).toEqual([
      { role: 'user', parts: [{ text: 'read the file' }] },
      {
        role: 'model',
        parts: [
          { text: 'reading it' },
          { functionCall: { name: 'read', args: { path: 'a.txt' } } },
        ],
      },
      {
        role: 'user',
        parts: [{ function_response: { name: 'read', response: { content: 'file contents' } } }],
      },
    ]);
  });

  it('groups the results of parallel calls into a single turn', async () => {
    let requestBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new GoogleProvider({ apiKey: 'test-key' });
    await provider.request(
      'gemini-test',
      [
        { id: 'm1', role: 'user', content: 'read both files' },
        {
          id: 'm2',
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 'call-1', name: 'read', arguments: { path: 'a.txt' } },
            { id: 'call-2', name: 'read', arguments: { path: 'b.txt' } },
          ],
        },
        { id: 'm3', role: 'tool', content: 'a contents', toolCallId: 'call-1' },
        { id: 'm4', role: 'tool', content: 'b contents', toolCallId: 'call-2' },
      ],
      []
    );

    const contents = requestBody?.contents as Array<{ role: string; parts: unknown[] }>;
    expect(contents).toHaveLength(3);
    // Gemini expects the results of one batch in a single turn, in order.
    expect(contents[2]?.role).toBe('user');
    expect(contents[2]?.parts).toEqual([
      { function_response: { name: 'read', response: { content: 'a contents' } } },
      { function_response: { name: 'read', response: { content: 'b contents' } } },
    ]);
  });
});

describe('GoogleProvider streaming', () => {
  it('carries the reason why the stream stopped', async () => {
    // A stream that was cut by the limit of the tokens is not a finished
    // answer: the reason must travel with the stream.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"Hel"}]}}]}',
        'data: {"candidates":[{"content":{"parts":[]},"finishReason":"MAX_TOKENS"}]}',
      ])
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new GoogleProvider({ apiKey: 'test-key' });
    const chunks = await collect(
      provider.streamRequest('gemini-test', [{ id: 'm1', role: 'user', content: 'hi' }], [])
    );

    const stop = chunks.find((chunk) => chunk.type === 'stop_reason');
    expect(stop).toMatchObject({ stopReason: 'max_tokens' });
  });
});

describe('ProviderRegistryImpl', () => {
  it('answers an existence check without building a credentialed provider', () => {
    const registry = new ProviderRegistryImpl();
    registry.initializeBuiltins();

    expect(registry.has('anthropic')).toBe(true);
    expect(registry.has('fake')).toBe(true);
    // Building a provider that needs an API key would throw; the optional
    // lookup must answer "not available" instead.
    expect(registry.get('anthropic')).toBeUndefined();
    expect(registry.get('fake')).toBeDefined();
  });
});
