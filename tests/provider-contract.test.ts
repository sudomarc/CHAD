/**
 * The contract of the providers.
 *
 * Every provider answers in its own format, but the runtime sees one
 * format: a text, a list of calls of tool, a usage and a reason to stop.
 * The suite below runs the same expectations against every adapter, with
 * a mocked HTTP answer: no key, no network.
 *
 * The failures are normalized too: a refused key, a rate limit and a
 * failure of the provider must be told apart by their kind, and not by
 * the text of a message that every provider writes in its own way.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderError } from '../src/domain/contracts.js';
import { AnthropicProvider } from '../src/gateway/adapters/anthropic.js';
import { GoogleProvider } from '../src/gateway/adapters/google.js';
import { NvidiaNIMProvider } from '../src/gateway/adapters/nvidia.js';
import { OpenAIProvider } from '../src/gateway/adapters/openai.js';
import type { ModelResponse, Provider, StreamChunk } from '../src/gateway/contracts.js';
import { isRetryableProviderError } from '../src/gateway/errors.js';
import { FakeProvider } from '../src/gateway/registry.js';

// ============================================================================
// Helpers
// ============================================================================

/** The messages every request of the suite carries. */
const MESSAGES = [{ id: 'm1', role: 'user' as const, content: 'hello' }];

/** An HTTP answer with a JSON body. */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Make the next HTTP answer the given one. */
function answerWith(body: unknown, status = 200): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => jsonResponse(body, status))
  );
}

/** The answer of a provider that refuses a request. */
function answerWithError(status: number, detail: string): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(detail, { status }))
  );
}

/** The failure of a request, as it was thrown. */
async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error
  );
}

// ============================================================================
// The contract of an adapter
// ============================================================================

interface AdapterContract {
  /** The name of the adapter, for the test names. */
  readonly name: string;
  /** The adapter under test. */
  readonly provider: Provider;
  /** The model the adapter is asked for. */
  readonly model: string;
  /** The body that the provider answers with. */
  readonly answer: unknown;
  /** What the answer becomes, once normalized. */
  readonly expected: {
    readonly content: string;
    readonly toolName: string;
    readonly toolArguments: Readonly<Record<string, unknown>>;
    readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
    readonly stopReason: ModelResponse['stopReason'];
  };
}

/**
 * Run the expectations of the contract against an adapter.
 *
 * The expectations are the same for every adapter: the wire format
 * differs, the contract does not.
 */
function itFollowsTheProviderContract(contract: AdapterContract): void {
  it('normalizes the answer of the provider', async () => {
    answerWith(contract.answer);

    const response = await contract.provider.request(contract.model, MESSAGES, []);

    expect(response.content).toBe(contract.expected.content);
    expect(response.toolCalls).toHaveLength(1);
    expect(response.toolCalls[0]?.name).toBe(contract.expected.toolName);
    expect(response.toolCalls[0]?.arguments).toEqual(contract.expected.toolArguments);
    expect(response.toolCalls[0]?.id).toBeTruthy();
    expect(response.usage).toEqual(contract.expected.usage);
    expect(response.stopReason).toBe(contract.expected.stopReason);
    expect(response.model).toBe(contract.model);
  });

  it('normalizes a refused key', async () => {
    answerWithError(401, '{"error":{"message":"invalid key"}}');

    const error = await failureOf(contract.provider.request(contract.model, MESSAGES, []));

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('authentication');
    expect((error as ProviderError).statusCode).toBe(401);
    expect(isRetryableProviderError(error)).toBe(false);
  });

  it('normalizes a refused request', async () => {
    answerWithError(400, '{"error":{"message":"bad request"}}');

    const error = await failureOf(contract.provider.request(contract.model, MESSAGES, []));

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_request');
    expect(isRetryableProviderError(error)).toBe(false);
  });

  it('normalizes a rate limit', async () => {
    answerWithError(429, '{"error":{"message":"slow down"}}');

    const error = await failureOf(contract.provider.request(contract.model, MESSAGES, []));

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('rate_limit');
    // A rate limit can be tried again.
    expect(isRetryableProviderError(error)).toBe(true);
  });

  it('normalizes a failure of the provider', async () => {
    answerWithError(503, 'the provider is down');

    const error = await failureOf(contract.provider.request(contract.model, MESSAGES, []));

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('server');
    expect(isRetryableProviderError(error)).toBe(true);
  });

  it('does not repeat the key in the failure', async () => {
    answerWithError(401, '{"error":{"message":"the key sk-test-**cret is refused"}}');

    const error = await failureOf(contract.provider.request(contract.model, MESSAGES, []));

    expect((error as Error).message).not.toContain('sk-test');
    expect((error as Error).message).toContain('[REDACTED]');
  });

  it('does not call a malformed answer a failure of the network', async () => {
    // The provider was reached, and it answered something that cannot be
    // read: the failure is not the network, and it is not retried.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not json at all', { status: 200 }))
    );

    const error = await failureOf(contract.provider.request(contract.model, MESSAGES, []));

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
    expect(isRetryableProviderError(error)).toBe(false);
  });

  it('declares its capabilities', () => {
    const capabilities = contract.provider.capabilitiesFor(contract.model);

    expect(capabilities.provider).toBe(contract.provider.name);
    expect(capabilities.model).toBe(contract.model);
    expect(capabilities.maxTokens).toBeGreaterThan(0);
    expect(capabilities.contextWindow).toBeGreaterThan(0);
  });
}

// ============================================================================
// The adapters
// ============================================================================

describe('OpenAIProvider', () => {
  itFollowsTheProviderContract({
    name: 'openai',
    provider: new OpenAIProvider({ apiKey: 'sk-test-secret' }),
    model: 'gpt-test',
    answer: {
      choices: [
        {
          message: {
            content: 'hello',
            tool_calls: [
              { id: 'call-1', function: { name: 'read', arguments: '{"path":"a.txt"}' } },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 12, completion_tokens: 5 },
    },
    expected: {
      content: 'hello',
      toolName: 'read',
      toolArguments: { path: 'a.txt' },
      usage: { inputTokens: 12, outputTokens: 5 },
      stopReason: 'tool_use',
    },
  });
});

describe('NvidiaNIMProvider', () => {
  itFollowsTheProviderContract({
    name: 'nvidia',
    provider: new NvidiaNIMProvider({ apiKey: 'test-secret' }),
    model: 'nim-test',
    answer: {
      choices: [
        {
          message: {
            content: 'hello',
            tool_calls: [
              { id: 'call-1', function: { name: 'read', arguments: '{"path":"a.txt"}' } },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 12, completion_tokens: 5 },
    },
    expected: {
      content: 'hello',
      toolName: 'read',
      toolArguments: { path: 'a.txt' },
      usage: { inputTokens: 12, outputTokens: 5 },
      stopReason: 'tool_use',
    },
  });
});

describe('AnthropicProvider', () => {
  itFollowsTheProviderContract({
    name: 'anthropic',
    provider: new AnthropicProvider({ apiKey: 'test-secret' }),
    model: 'claude-test',
    answer: {
      content: [
        { type: 'text', text: 'hello' },
        { type: 'tool_use', id: 'tool-1', name: 'read', input: { path: 'a.txt' } },
      ],
      stop_reason: 'tool_use',
      usage: { input_tokens: 12, output_tokens: 5 },
    },
    expected: {
      content: 'hello',
      toolName: 'read',
      toolArguments: { path: 'a.txt' },
      usage: { inputTokens: 12, outputTokens: 5 },
      stopReason: 'tool_use',
    },
  });
});

describe('GoogleProvider', () => {
  itFollowsTheProviderContract({
    name: 'google',
    provider: new GoogleProvider({ apiKey: 'test-secret' }),
    model: 'gemini-test',
    answer: {
      candidates: [
        {
          content: {
            parts: [{ text: 'hello' }, { functionCall: { name: 'read', args: { path: 'a.txt' } } }],
          },
          finishReason: 'STOP',
        },
      ],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5 },
    },
    expected: {
      content: 'hello',
      toolName: 'read',
      toolArguments: { path: 'a.txt' },
      usage: { inputTokens: 12, outputTokens: 5 },
      stopReason: 'end_turn',
    },
  });
});

// ============================================================================
// The fake provider
// ============================================================================

// ============================================================================
// The failures of a stream
// ============================================================================

describe('the failure of a stream', () => {
  it('is normalized when the connection breaks in the middle of the answer', async () => {
    // The stream sends one chunk, and the connection breaks. The failure
    // must carry a kind, like every other failure of a provider.
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(
            new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Hel"}}]}\n')
          );
          return;
        }
        controller.error(new Error('the connection was closed'));
      },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(body, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          })
      )
    );

    const provider = new OpenAIProvider({ apiKey: 'sk-test-secret' });
    const chunks: StreamChunk[] = [];
    const error = await failureOf(
      (async () => {
        for await (const chunk of provider.streamRequest('gpt-test', MESSAGES, [])) {
          chunks.push(chunk);
        }
      })()
    );

    // The chunk that was sent before the failure is kept.
    expect(chunks).toEqual([{ type: 'content', text: 'Hel' }]);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('network');
    expect(isRetryableProviderError(error)).toBe(true);
  });
});

// ============================================================================
// The fake provider
// ============================================================================

describe('FakeProvider', () => {
  it('answers the text that the test wrote', async () => {
    const provider = new FakeProvider([
      { content: 'hello', toolCalls: [], stopReason: 'end_turn', model: 'fake-model' },
    ]);

    const response = await provider.request('fake-model', MESSAGES, []);

    expect(response.content).toBe('hello');
    expect(response.stopReason).toBe('end_turn');
    expect(provider.calls).toHaveLength(1);
  });

  it('answers the call of tool that the test wrote', async () => {
    const provider = new FakeProvider([
      {
        content: '',
        toolCalls: [{ id: 'call-1', name: 'read', arguments: { path: 'a.txt' } }],
        stopReason: 'tool_use',
        model: 'fake-model',
      },
    ]);

    const response = await provider.request('fake-model', MESSAGES, []);

    expect(response.toolCalls).toHaveLength(1);
    expect(response.toolCalls[0]?.name).toBe('read');
    expect(response.toolCalls[0]?.arguments).toEqual({ path: 'a.txt' });
  });

  it('raises the failure that the test wrote', async () => {
    const provider = new FakeProvider([], new Error('the provider is down'));

    const error = await failureOf(provider.request('fake-model', MESSAGES, []));

    expect((error as Error).message).toBe('the provider is down');
  });

  it('sends the events of the stream that the test wrote', async () => {
    const provider = new FakeProvider([], undefined, [
      [
        { type: 'content', text: 'hel' },
        { type: 'content', text: 'lo' },
        { type: 'usage', usage: { inputTokens: 3, outputTokens: 2 } },
      ],
    ]);

    const chunks = [];
    for await (const chunk of provider.streamRequest?.('fake-model', MESSAGES, []) ?? []) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual([
      { type: 'content', text: 'hel' },
      { type: 'content', text: 'lo' },
      { type: 'usage', usage: { inputTokens: 3, outputTokens: 2 } },
    ]);
  });

  it('has no stream when the test wrote none', async () => {
    const provider = new FakeProvider();

    // The method is absent: the runtime asks the provider for a completed
    // response instead of a stream that the provider never sends.
    expect(provider.streamRequest).toBeUndefined();
    expect(provider.capabilitiesFor('fake-model').streaming).toBe(false);
  });

  it('declares that it streams when the test wrote a stream', () => {
    const provider = new FakeProvider([], undefined, [[{ type: 'content', text: 'hello' }]]);

    expect(provider.capabilitiesFor('fake-model').streaming).toBe(true);
  });

  it('does not build a stream from a completed response', async () => {
    // The fake answers a completed response, and it has no stream: the
    // runtime must not turn the answer into a stream of chunks.
    const provider = new FakeProvider([
      { content: 'hello', toolCalls: [], stopReason: 'end_turn', model: 'fake-model' },
    ]);

    const response = await provider.request('fake-model', MESSAGES, []);

    expect(response.content).toBe('hello');
    expect(provider.streamRequest).toBeUndefined();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
