/**
 * The validation of the contracts at the boundaries.
 *
 * The types of the domain exist at compile time only: the data that comes
 * from the providers, from the persistence and from the events is parsed
 * with a schema, and a value that does not match is refused where it
 * enters — not three layers later, in a place that has nothing to do with
 * its cause.
 *
 * The suite below checks the three boundaries:
 * - the answer of a provider, refused with the kind of failure that says
 *   the answer is wrong;
 * - the record of the persistence, reported as corrupted when it is read;
 * - the event, refused when its payload does not match its schema.
 *
 * No key, and no network: the HTTP answers are mocked.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderError, Task } from '../src/domain/contracts.js';
import { InvalidEventError, createRuntimeEvent, parseRuntimeEvent } from '../src/domain/events.js';
import {
  ActionPerformedSchema,
  MessageSchema,
  ModelRequestSchema,
  ModelResponseSchema,
  PermissionRequestSchema,
  ProviderCapabilitiesSchema,
  SessionRecordSchema,
  TaskRecordSchema,
  ToolCallSchema,
  ToolResultSchema,
  UsageSchema,
} from '../src/domain/schemas.js';
import { AnthropicProvider } from '../src/gateway/adapters/anthropic.js';
import { GoogleProvider } from '../src/gateway/adapters/google.js';
import { OpenAIProvider } from '../src/gateway/adapters/openai.js';
import { isRetryableProviderError } from '../src/gateway/errors.js';
import { CorruptedRecordError, SessionStore } from '../src/runtime/sessions/store.js';

// ============================================================================
// Helpers
// ============================================================================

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

/** The failure of a request, as it was thrown. */
async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error
  );
}

/** A stream of server-sent events. */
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

/** The chunks of a stream, as they were emitted. */
async function collect(stream: AsyncIterable<unknown>): Promise<unknown[]> {
  const chunks: unknown[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

// ============================================================================
// The schemas of the contracts
// ============================================================================

describe('the schemas of the contracts', () => {
  it('accepts a message that matches the contract', () => {
    const parsed = MessageSchema.parse({
      id: 'm1',
      role: 'user',
      content: 'hello',
    });

    expect(parsed.role).toBe('user');
  });

  it('refuses a message whose role is unknown', () => {
    const parsed = MessageSchema.safeParse({
      id: 'm1',
      role: 'wizard',
      content: 'hello',
    });

    expect(parsed.success).toBe(false);
  });

  it('refuses a call of a tool whose arguments are not a record', () => {
    const parsed = ToolCallSchema.safeParse({
      id: 'call-1',
      name: 'read',
      arguments: 'a.txt',
    });

    expect(parsed.success).toBe(false);
  });

  it('refuses a result of a tool without its identifier', () => {
    const parsed = ToolResultSchema.safeParse({
      name: 'read',
      output: 'the content',
    });

    expect(parsed.success).toBe(false);
  });

  it('keeps what a command reported, and refuses an impossible size', () => {
    const parsed = ToolResultSchema.safeParse({
      toolCallId: 'call-1',
      name: 'shell',
      output: 'ok',
      command: 'bun test',
      exitCode: 0,
      outputLength: 2,
      truncated: false,
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.exitCode).toBe(0);
      expect(parsed.data.outputLength).toBe(2);
    }

    const impossible = ToolResultSchema.safeParse({
      toolCallId: 'call-1',
      name: 'shell',
      outputLength: -1,
    });

    expect(impossible.success).toBe(false);
  });

  it('refuses a usage with a negative number of tokens', () => {
    const parsed = UsageSchema.safeParse({
      inputTokens: 12,
      outputTokens: -1,
    });

    expect(parsed.success).toBe(false);
  });

  it('refuses a request of a model without its tools', () => {
    const parsed = ModelRequestSchema.safeParse({
      model: 'gpt-test',
      messages: MESSAGES,
    });

    expect(parsed.success).toBe(false);
  });

  it('refuses an answer of a model without a reason to stop', () => {
    const parsed = ModelResponseSchema.safeParse({
      content: 'hello',
      toolCalls: [],
      model: 'gpt-test',
    });

    expect(parsed.success).toBe(false);
  });

  it('refuses the capabilities of a provider without a context window', () => {
    const parsed = ProviderCapabilitiesSchema.safeParse({
      model: 'gpt-test',
      provider: 'openai',
      streaming: true,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 4096,
    });

    expect(parsed.success).toBe(false);
  });

  it('refuses a task whose status is unknown', () => {
    const parsed = TaskRecordSchema.safeParse({
      id: 'task-1',
      description: 'a task',
      status: 'thinking',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    expect(parsed.success).toBe(false);
  });

  it('refuses a session without its model', () => {
    const parsed = SessionRecordSchema.safeParse({
      id: 'sess-1',
      provider: 'openai',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    expect(parsed.success).toBe(false);
  });

  it('refuses a request of permission whose risk is unknown', () => {
    const parsed = PermissionRequestSchema.safeParse({
      tool: 'shell',
      toolCallId: 'call-1',
      arguments: { command: 'ls' },
      risk: 'spicy',
    });

    expect(parsed.success).toBe(false);
  });

  it('refuses an action of a report whose kind is unknown', () => {
    const parsed = ActionPerformedSchema.safeParse({
      kind: 'telepathy',
      target: 'a.txt',
      ok: true,
      detail: 'the file was written',
    });

    expect(parsed.success).toBe(false);
  });
});

// ============================================================================
// The boundary of the providers
// ============================================================================

describe('the boundary of a provider', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refuses an answer whose shape is wrong', async () => {
    // The provider was reached, and it answered something else: the
    // failure is not the network, and it is not retried.
    answerWith({ choices: [{ message: { content: 42 } }] });

    const error = await failureOf(
      new OpenAIProvider({ apiKey: 'sk-test-secret' }).request('gpt-test', MESSAGES, [])
    );

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
    expect(isRetryableProviderError(error)).toBe(false);
  });

  it('refuses an answer that holds no choice', async () => {
    answerWith({ choices: [] });

    const error = await failureOf(
      new OpenAIProvider({ apiKey: 'sk-test-secret' }).request('gpt-test', MESSAGES, [])
    );

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
    expect((error as Error).message).toContain('no choice');
  });

  it('refuses an answer of Anthropic whose shape is wrong', async () => {
    answerWith({ content: 'a text instead of a list of blocks' });

    const error = await failureOf(
      new AnthropicProvider({ apiKey: 'test-secret' }).request('claude-test', MESSAGES, [])
    );

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
  });

  it('refuses a text block of Anthropic that carries no text', async () => {
    // The block says that it is a text, and it holds none: the answer is
    // empty, and it must not be read as an empty success.
    answerWith({ content: [{ type: 'text' }], stop_reason: 'end_turn' });

    const error = await failureOf(
      new AnthropicProvider({ apiKey: 'test-secret' }).request('claude-test', MESSAGES, [])
    );

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
  });

  it('accepts a block of Anthropic that CHAD does not know', async () => {
    // The API adds blocks: a block that CHAD does not read is not a
    // malformed answer.
    answerWith({ content: [{ type: 'thinking', thinking: 'hmm' }], stop_reason: 'end_turn' });

    const response = await new AnthropicProvider({ apiKey: 'test-secret' }).request(
      'claude-test',
      MESSAGES,
      []
    );

    expect(response.content).toBe('');
  });

  it('refuses an answer of Google that holds neither a candidate nor a usage', async () => {
    answerWith({});

    const error = await failureOf(
      new GoogleProvider({ apiKey: 'test-secret' }).request('gemini-test', MESSAGES, [])
    );

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
  });

  it('refuses an answer that holds a choice without a message', async () => {
    // The choice says that the answer is over, and it carries no message:
    // the answer is empty, and it must not be read as an empty success.
    answerWith({ choices: [{ finish_reason: 'stop' }] });

    const error = await failureOf(
      new OpenAIProvider({ apiKey: 'sk-test-secret' }).request('gpt-test', MESSAGES, [])
    );

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
  });

  it('refuses an answer of Google whose shape is wrong', async () => {
    answerWith({ candidates: [{ content: { parts: 'a text' } }] });

    const error = await failureOf(
      new GoogleProvider({ apiKey: 'test-secret' }).request('gemini-test', MESSAGES, [])
    );

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
  });

  it('refuses a fragment of a stream whose shape is wrong', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => sseResponse(['data: {"choices":[{"delta":{"content":42}}]}']))
    );

    const provider = new OpenAIProvider({ apiKey: 'test-key' });
    const error = await failureOf(collect(provider.streamRequest('gpt-test', MESSAGES, [])));

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
  });

  it('refuses an event of a stream of Anthropic whose shape is wrong', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => sseResponse(['data: {"type":"content_block_delta","delta":{"text":42}}']))
    );

    const provider = new AnthropicProvider({ apiKey: 'test-key' });
    const error = await failureOf(collect(provider.streamRequest('claude-test', MESSAGES, [])));

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
  });

  it('refuses a delta of Anthropic that says nothing about what it carries', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => sseResponse(['data: {"type":"content_block_delta","delta":{}}']))
    );

    const provider = new AnthropicProvider({ apiKey: 'test-key' });
    const error = await failureOf(collect(provider.streamRequest('claude-test', MESSAGES, [])));

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
  });

  it('refuses a fragment that carries neither a choice nor a usage', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => sseResponse(['data: {}']))
    );

    const provider = new OpenAIProvider({ apiKey: 'test-key' });
    const error = await failureOf(collect(provider.streamRequest('gpt-test', MESSAGES, [])));

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
  });

  it('accepts a fragment that carries a null usage', async () => {
    // The documented shape of the fragments allows a null usage: a
    // fragment that carries no usage says so with a null.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse([
          'data: {"choices":[{"delta":{"content":"Hel"}}],"usage":null}',
          'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1}}',
        ])
      )
    );

    const provider = new OpenAIProvider({ apiKey: 'test-key' });
    const chunks = await collect(provider.streamRequest('gpt-test', MESSAGES, []));

    expect(chunks.filter((chunk) => (chunk as { type: string }).type === 'content')).toHaveLength(
      1
    );
  });

  it('refuses a streamed usage that is not a count of tokens', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse(['data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":-1}}'])
      )
    );

    const provider = new OpenAIProvider({ apiKey: 'test-key' });
    const error = await failureOf(collect(provider.streamRequest('gpt-test', MESSAGES, [])));

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('invalid_response');
  });

  it('keeps a stream of a valid answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => sseResponse(['data: {"choices":[{"delta":{"content":"Hel"}}]}']))
    );

    const provider = new OpenAIProvider({ apiKey: 'test-key' });
    const chunks = await collect(provider.streamRequest('gpt-test', MESSAGES, []));

    expect(chunks).toEqual([{ type: 'content', text: 'Hel' }]);
  });
});

// ============================================================================
// The boundary of the events
// ============================================================================

describe('the boundary of the events', () => {
  it('builds an event whose payload matches its schema', () => {
    const event = createRuntimeEvent('model_stream_chunk', { text: 'hello' });

    expect(event.type).toBe('model_stream_chunk');
    expect(event.payload).toEqual({ text: 'hello' });
  });

  it('refuses an event whose payload does not match its schema', () => {
    expect(() => createRuntimeEvent('model_stream_chunk', { text: 42 } as never)).toThrow(
      InvalidEventError
    );
  });

  it('refuses an event that comes back from the persistence with a payload of the wrong shape', () => {
    expect(() =>
      parseRuntimeEvent({
        type: 'tool_completed',
        timestamp: new Date('2026-01-01T00:00:00.000Z'),
        payload: { tool: 'write', ok: true },
      })
    ).toThrow(InvalidEventError);
  });

  it('accepts an event that comes back from the persistence', () => {
    const event = parseRuntimeEvent({
      type: 'model_stream_chunk',
      timestamp: new Date('2026-01-01T00:00:00.000Z'),
      payload: { text: 'hello' },
    });

    expect(event.payload).toEqual({ text: 'hello' });
  });
});

// ============================================================================
// The boundary of the persistence
// ============================================================================

describe('the boundary of the persistence', () => {
  let workspace: string;
  let store: SessionStore;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'chad-contracts-'));
    store = new SessionStore(join(workspace, 'sessions.db'));
  });

  afterEach(() => {
    store.close();
    rmSync(workspace, { recursive: true, force: true });
  });

  it('reports a task whose status is corrupted', () => {
    const sessionId = store.createSession();
    const task = new Task('task-1', 'a task');
    store.saveTask(task, sessionId);

    // The row is damaged behind the back of the store.
    store.transaction(() => {
      (
        store as unknown as {
          db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
        }
      ).db
        .prepare('UPDATE tasks SET status = ? WHERE id = ?')
        .run('thinking', 'task-1');
    });

    expect(() => store.getTask('task-1')).toThrow(CorruptedRecordError);
  });

  it('reports a message whose role is corrupted', () => {
    const sessionId = store.createSession();
    const task = new Task('task-2', 'a task');
    store.saveTask(task, sessionId);
    store.saveMessage('task-2', { id: 'm1', role: 'user', content: 'hello' });

    store.transaction(() => {
      (
        store as unknown as {
          db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
        }
      ).db
        .prepare('UPDATE messages SET role = ? WHERE task_id = ?')
        .run('wizard', 'task-2');
    });

    expect(() => store.getTask('task-2')).toThrow(CorruptedRecordError);
  });

  it('reports a task whose time is corrupted', () => {
    const sessionId = store.createSession();
    const task = new Task('task-time', 'a task');
    store.saveTask(task, sessionId);

    store.transaction(() => {
      (
        store as unknown as {
          db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
        }
      ).db
        .prepare('UPDATE tasks SET created_at = ? WHERE id = ?')
        .run('not-a-date', 'task-time');
    });

    expect(() => store.getTask('task-time')).toThrow(CorruptedRecordError);
  });

  it('reports a call of tool that is corrupted', () => {
    const sessionId = store.createSession();
    const task = new Task('task-calls', 'a task');
    store.saveTask(task, sessionId);
    store.saveMessage('task-calls', { id: 'm1', role: 'assistant', content: 'hello' });

    store.transaction(() => {
      (
        store as unknown as {
          db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
        }
      ).db
        .prepare('UPDATE messages SET tool_calls = ? WHERE task_id = ?')
        .run('[{"name":"read"}]', 'task-calls');
    });

    // The call of tool is there, and it does not match the contract: the
    // record is reported, and it is not silently emptied.
    expect(() => store.getTask('task-calls')).toThrow(CorruptedRecordError);
  });

  it('reports a result of a tool that is corrupted', () => {
    const sessionId = store.createSession();
    const task = new Task('task-3', 'a task');
    store.saveTask(task, sessionId);
    store.saveToolResult('task-3', {
      toolCallId: 'call-1',
      name: 'read',
      output: 'the content',
    });

    store.transaction(() => {
      (
        store as unknown as {
          db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
        }
      ).db
        .prepare('UPDATE tool_results SET output = ? WHERE task_id = ?')
        .run(Buffer.from([0, 255]), 'task-3');
    });

    expect(() => store.getTask('task-3')).toThrow(CorruptedRecordError);
  });

  it('reports an event whose payload is corrupted', () => {
    const sessionId = store.createSession();
    const task = new Task('task-4', 'a task');
    store.saveTask(task, sessionId);
    store.appendEvent('task-4', createRuntimeEvent('model_stream_chunk', { text: 'hello' }));

    store.transaction(() => {
      (
        store as unknown as {
          db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
        }
      ).db
        .prepare('UPDATE events SET payload = ? WHERE task_id = ?')
        .run('{"text":42}', 'task-4');
    });

    expect(() => store.getEvents('task-4')).toThrow(CorruptedRecordError);
  });

  it('reports an event whose payload is not valid JSON', () => {
    const sessionId = store.createSession();
    const task = new Task('task-5', 'a task');
    store.saveTask(task, sessionId);
    store.appendEvent('task-5', createRuntimeEvent('model_stream_chunk', { text: 'hello' }));

    store.transaction(() => {
      (
        store as unknown as {
          db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
        }
      ).db
        .prepare('UPDATE events SET payload = ? WHERE task_id = ?')
        .run('{not json', 'task-5');
    });

    expect(() => store.getEvents('task-5')).toThrow(CorruptedRecordError);
  });

  it('reads a record that matches its schema', () => {
    const sessionId = store.createSession();
    const task = new Task('task-6', 'a task');
    store.saveTask(task, sessionId);
    store.saveMessage('task-6', { id: 'm1', role: 'user', content: 'hello' });

    const restored = store.getTask('task-6');

    expect(restored?.description).toBe('a task');
    expect(restored?.messages).toHaveLength(1);
  });
});
