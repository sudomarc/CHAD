/**
 * TUI runtime state: the state machine driven by agent loop events.
 */

import { describe, expect, it } from 'vitest';
import type { RuntimeEvent } from '../src/domain/events.js';
import { PermissionBroker } from '../src/tui/permission-broker.js';
import { RuntimeStateStore } from '../src/tui/runtime-state.js';

function event<T extends RuntimeEvent['type']>(
  type: T,
  payload: Extract<RuntimeEvent, { type: T }>['payload']
): RuntimeEvent {
  return { type, timestamp: new Date(), payload } as RuntimeEvent;
}

describe('RuntimeStateStore', () => {
  it('starts empty and idle', () => {
    const store = new RuntimeStateStore({ provider: 'fake', model: 'fake-model' });

    expect(store.snapshot.entries).toHaveLength(0);
    expect(store.snapshot.activity).toBe('idle');
    expect(store.snapshot.running).toBe(false);
    expect(store.snapshot.provider).toBe('fake');
    expect(store.snapshot.model).toBe('fake-model');
  });

  it('records user messages', () => {
    const store = new RuntimeStateStore();
    store.addUserMessage('do it');

    expect(store.snapshot.entries).toHaveLength(1);
    expect(store.snapshot.entries[0]).toMatchObject({ kind: 'user', content: 'do it' });
  });

  it('shows a restored conversation without the system prompt', () => {
    const store = new RuntimeStateStore();

    store.restoreConversation(
      [
        { id: 'm1', role: 'system', content: 'You are CHAD.' },
        { id: 'm2', role: 'user', content: 'read the file' },
        { id: 'm3', role: 'assistant', content: 'reading' },
      ],
      []
    );

    const entries = store.snapshot.entries;
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ kind: 'user', content: 'read the file' });
    expect(entries[1]).toMatchObject({ kind: 'assistant', content: 'reading' });
  });

  it('shows the recorded tool calls of a restored conversation', () => {
    const store = new RuntimeStateStore();

    store.restoreConversation(
      [
        {
          id: 'm2',
          role: 'assistant',
          content: 'reading',
          toolCalls: [{ id: 'call-1', name: 'read', arguments: { path: 'a.txt' } }],
        },
        { id: 'm3', role: 'tool', content: 'file contents', toolCallId: 'call-1' },
      ],
      [{ toolCallId: 'call-1', name: 'read', output: 'file contents' }]
    );

    const toolEntry = store.snapshot.entries.find((entry) => entry.kind === 'tool');
    expect(toolEntry).toMatchObject({
      tool: 'read',
      args: { path: 'a.txt' },
      status: 'ok',
      output: 'file contents',
    });
  });

  it('shows a failed tool call of a restored conversation as an error', () => {
    const store = new RuntimeStateStore();

    store.restoreConversation(
      [
        {
          id: 'm2',
          role: 'assistant',
          content: 'reading',
          toolCalls: [{ id: 'call-1', name: 'read', arguments: { path: 'a.txt' } }],
        },
        { id: 'm3', role: 'tool', content: 'not found', toolCallId: 'call-1' },
      ],
      [{ toolCallId: 'call-1', name: 'read', error: 'not found' }]
    );

    const toolEntry = store.snapshot.entries.find((entry) => entry.kind === 'tool');
    expect(toolEntry).toMatchObject({ status: 'error', error: 'not found' });
  });

  it('accumulates streamed assistant text into a single entry', () => {
    const store = new RuntimeStateStore();

    store.applyEvent(event('model_stream_chunk', { text: 'Hello ' }));
    store.applyEvent(event('model_stream_chunk', { text: 'world' }));

    const assistantEntries = store.snapshot.entries.filter((entry) => entry.kind === 'assistant');
    expect(assistantEntries).toHaveLength(1);
    expect(assistantEntries[0]).toMatchObject({ content: 'Hello world', streaming: true });
    expect(store.snapshot.activity).toBe('streaming');
  });

  it('finalises the streamed assistant entry when the response arrives', () => {
    const store = new RuntimeStateStore();

    store.applyEvent(event('model_stream_chunk', { text: 'Hello ' }));
    store.applyEvent(
      event('model_response_received', {
        request: 1,
        toolCalls: 0,
        contentLength: 6,
        content: 'Hello world',
      })
    );

    const assistantEntries = store.snapshot.entries.filter((entry) => entry.kind === 'assistant');
    expect(assistantEntries).toHaveLength(1);
    expect(assistantEntries[0]).toMatchObject({ content: 'Hello world', streaming: false });
  });

  it('tracks tool calls from request to completion', () => {
    const store = new RuntimeStateStore();

    store.applyEvent(
      event('tool_requested', { tool: 'read', toolCallId: 'call-1', arguments: { path: 'a.txt' } })
    );

    const pending = store.snapshot.entries.find((entry) => entry.kind === 'tool');
    expect(pending).toMatchObject({ kind: 'tool', tool: 'read', status: 'pending' });
    expect(store.snapshot.activity).toBe('tool');

    store.applyEvent(
      event('tool_completed', {
        tool: 'read',
        toolCallId: 'call-1',
        ok: true,
        durationMs: 12,
        output: 'file contents',
        outputLength: 13,
      })
    );

    const completed = store.snapshot.entries.find((entry) => entry.kind === 'tool');
    expect(completed).toMatchObject({
      status: 'ok',
      durationMs: 12,
      output: 'file contents',
    });
  });

  it('marks failed tool calls', () => {
    const store = new RuntimeStateStore();

    store.applyEvent(
      event('tool_requested', { tool: 'shell', toolCallId: 'call-2', arguments: {} })
    );
    store.applyEvent(
      event('tool_completed', {
        tool: 'shell',
        toolCallId: 'call-2',
        ok: false,
        error: 'boom',
        durationMs: 3,
      })
    );

    const completed = store.snapshot.entries.find((entry) => entry.kind === 'tool');
    expect(completed).toMatchObject({ status: 'error', error: 'boom' });
  });

  it('distinguishes a policy denial from an interactive permission request', () => {
    const store = new RuntimeStateStore();

    store.applyEvent(
      event('permission_required', {
        tool: 'shell',
        toolCallId: 'call-3',
        arguments: {},
        risk: 'execute',
        decision: 'ask',
      })
    );
    expect(store.snapshot.notice).toBe('Permission required for shell');

    store.applyEvent(
      event('permission_required', {
        tool: 'write',
        toolCallId: 'call-4',
        arguments: {},
        risk: 'write',
        decision: 'deny',
      })
    );
    expect(store.snapshot.notice).toBe('Permission denied by policy for write');
  });

  it('counts requests, iterations and tool calls in the budget', () => {
    const store = new RuntimeStateStore({
      limits: {
        maxIterations: 4,
        maxRequests: 8,
        maxToolCalls: 6,
        maxWallClockSeconds: 60,
        maxOutputBytes: 1024,
      },
    });

    store.applyEvent(
      event('model_request_started', {
        request: 2,
        model: 'm',
        provider: 'fake',
        messagesCount: 1,
        toolsCount: 3,
      })
    );
    store.applyEvent(
      event('tool_requested', { tool: 'read', toolCallId: 'call-1', arguments: {} })
    );
    store.applyEvent(
      event('iteration_completed', {
        iteration: 1,
        toolCallsInIteration: 1,
        remainingBudget: { iterations: 3, requests: 6, toolCalls: 5 },
      })
    );

    expect(store.snapshot.budget.requests.used).toBe(2);
    expect(store.snapshot.budget.requests.total).toBe(8);
    expect(store.snapshot.budget.toolCalls.used).toBe(1);
    expect(store.snapshot.budget.iterations.used).toBe(1);
    expect(store.snapshot.budget.iterations.total).toBe(4);
  });

  it('marks the task as finished and stops the activity', () => {
    const store = new RuntimeStateStore();

    store.applyEvent(event('user_message_accepted', { task: 'x', taskId: 'task-1' }));
    expect(store.snapshot.running).toBe(true);

    store.applyEvent(
      event('task_finished', {
        report: {
          taskId: 'task-1',
          status: 'completed',
          outcome: 'completed',
          iterations: 1,
          requests: 1,
          toolCalls: 0,
          wallClockSeconds: 0.1,
          actions: [],
          filesChanged: [],
          checksRun: [],
          unverified: [],
          results: [],
        },
      })
    );

    expect(store.snapshot.running).toBe(false);
    expect(store.snapshot.activity).toBe('idle');
    expect(store.snapshot.entries.at(-1)).toMatchObject({ kind: 'system' });
  });

  it('records task failures as errors', () => {
    const store = new RuntimeStateStore();

    store.applyEvent(
      event('task_failed', { taskId: 'task-1', error: 'provider exploded', status: 'failed' })
    );

    expect(store.snapshot.entries.at(-1)).toMatchObject({
      kind: 'error',
      content: 'provider exploded',
    });
    expect(store.snapshot.running).toBe(false);
  });

  it('clears the transcript', () => {
    const store = new RuntimeStateStore();
    store.addUserMessage('hello');
    store.setNotice('something');

    store.clear();

    expect(store.snapshot.entries).toHaveLength(0);
    expect(store.snapshot.notice).toBeUndefined();
  });
});

describe('PermissionBroker', () => {
  const request = {
    tool: 'shell',
    toolCallId: 'call-1' as never,
    arguments: { command: 'ls' },
    risk: 'execute' as const,
  };

  it('resolves a pending request', async () => {
    const broker = new PermissionBroker();
    const pending = broker.request(request);

    expect(broker.pendingRequest?.tool).toBe('shell');
    expect(broker.resolve('allow')).toBe(true);

    await expect(pending).resolves.toBe('allow');
    expect(broker.pendingRequest).toBeUndefined();
  });

  it('denies when nothing is pending', () => {
    const broker = new PermissionBroker();
    expect(broker.resolve('deny')).toBe(false);
  });

  it('denies the previous request when a second one arrives', async () => {
    const broker = new PermissionBroker();
    const first = broker.request(request);
    const second = broker.request({ ...request, tool: 'write' });

    await expect(first).resolves.toBe('deny');
    expect(broker.pendingRequest?.tool).toBe('write');

    broker.resolve('allow');
    await expect(second).resolves.toBe('allow');
  });

  it('cancels a pending request', async () => {
    const broker = new PermissionBroker();
    const pending = broker.request(request);

    broker.cancel();

    await expect(pending).resolves.toBe('deny');
    expect(broker.hasPending).toBe(false);
  });
});
