/**
 * Session store: CRUD over sessions, tasks, messages and tool results.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Task } from '../src/domain/contracts.js';
import type { SessionId } from '../src/domain/contracts.js';
import { openSqliteDatabase } from '../src/runtime/sessions/sqlite.js';
import { SessionStore } from '../src/runtime/sessions/store.js';

let workspace: string;
let store: SessionStore;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chad-session-'));
  store = new SessionStore(join(workspace, 'sessions.db'));
});

afterEach(async () => {
  store.close();
  await rm(workspace, { recursive: true, force: true });
});

describe('SessionStore sessions', () => {
  it('creates and lists sessions', () => {
    const id = store.createSession();

    expect(store.listSessions().map((session) => session.id)).toEqual([id]);
    expect(store.getSession(id)?.id).toBe(id);
    expect(store.getSession('sess-missing' as SessionId)).toBeNull();
  });

  it('deletes a session with its tasks, messages and tool results', () => {
    const sessionId = store.createSession();
    const task = new Task('task-1', 'do the thing');
    task.messages = [
      { id: 'm1', role: 'user', content: 'do the thing' },
      { id: 'm2', role: 'assistant', content: 'done' },
    ];
    task.results = [{ toolCallId: 'call-1', name: 'read', output: 'file contents' }];

    store.saveTask(task, sessionId, 'fake', 'fake-model');
    for (const message of task.messages) {
      store.saveMessage(task.id, message);
    }
    for (const result of task.results) {
      store.saveToolResult(task.id, result);
    }

    expect(store.listTasks(sessionId)).toHaveLength(1);
    expect(store.deleteSession(sessionId)).toBe(true);
    expect(store.getSession(sessionId)).toBeNull();
    expect(store.listTasks(sessionId)).toHaveLength(0);
    expect(store.getLatestTask(sessionId)).toBeNull();
    // Deleting a session that is already gone is not an error.
    expect(store.deleteSession(sessionId)).toBe(false);
  });
});

describe('SessionStore tasks', () => {
  it('restores a task with its messages, tool calls and results', () => {
    const sessionId = store.createSession();
    const task = new Task('task-2', 'read the file');
    task.status = 'completed';
    task.messages = [
      { id: 'm1', role: 'system', content: 'You are CHAD.' },
      { id: 'm2', role: 'user', content: 'read the file' },
      {
        id: 'm3',
        role: 'assistant',
        content: 'reading',
        toolCalls: [{ id: 'call-1', name: 'read', arguments: { path: 'a.txt' } }],
      },
      { id: 'm4', role: 'tool', content: 'file contents', toolCallId: 'call-1' },
    ];
    task.results = [{ toolCallId: 'call-1', name: 'read', output: 'file contents' }];

    store.saveTask(task, sessionId, 'fake', 'fake-model');
    for (const message of task.messages) {
      store.saveMessage(task.id, message);
    }
    for (const result of task.results) {
      store.saveToolResult(task.id, result);
    }

    const restored = store.getTask(task.id);
    expect(restored).not.toBeNull();
    expect(restored?.description).toBe('read the file');
    expect(restored?.status).toBe('completed');
    expect(restored?.provider).toBe('fake');
    expect(restored?.model).toBe('fake-model');
    expect(restored?.messages.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
    ]);
    // The tool call survives the round trip, so a resumed conversation can be
    // replayed to a provider.
    expect(restored?.messages[2]?.toolCalls).toEqual([
      { id: 'call-1', name: 'read', arguments: { path: 'a.txt' } },
    ]);
    expect(restored?.messages[3]?.toolCallId).toBe('call-1');
    expect(restored?.results).toEqual([
      { toolCallId: 'call-1', name: 'read', output: 'file contents', id: expect.any(String) },
    ]);

    expect(store.getLatestTask(sessionId)?.id).toBe(task.id);
  });

  it('ignores a damaged tool call column instead of failing to load', () => {
    const sessionId = store.createSession();
    const task = new Task('task-3', 'broken history');
    store.saveTask(task, sessionId);

    // Write an unparsable value directly to simulate a damaged row.
    store.saveMessage(task.id, { id: 'm1', role: 'assistant', content: 'hello' });
    const db = (
      store as unknown as {
        db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
      }
    ).db;
    db.prepare('UPDATE messages SET tool_calls = ? WHERE task_id = ?').run('{oops', task.id);

    const restored = store.getTask(task.id);
    expect(restored?.messages[0]?.toolCalls).toEqual([]);
  });

  it('marks a task as resumed', () => {
    const sessionId = store.createSession();
    const task = new Task('task-4', 'resume me');
    store.saveTask(task, sessionId);

    // A task that was never restored is not marked.
    expect(store.listTasks(sessionId)[0]?.resumedAt).toBeUndefined();

    store.markTaskResumed(task.id);

    const marked = store.listTasks(sessionId)[0]?.resumedAt;
    expect(marked).toBeInstanceOf(Date);
  });

  it('keeps the resumed marker when the task is saved again', () => {
    const sessionId = store.createSession();
    const task = new Task('task-5', 'resume then save');
    store.saveTask(task, sessionId);
    store.markTaskResumed(task.id);

    // The marker says that the conversation was restored: saving the task
    // again must not erase it.
    store.saveTask(task, sessionId);

    expect(store.listTasks(sessionId)[0]?.resumedAt).toBeInstanceOf(Date);
  });
});

describe('SessionStore migration', () => {
  it('adds the resumed column to a database of an earlier version', async () => {
    const path = join(workspace, 'old.db');

    // A database of an earlier version: the tasks table has no resumed
    // column.
    const old = openSqliteDatabase(path);
    old.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL,
        provider TEXT,
        model TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        tool_call_id TEXT,
        tool_calls TEXT,
        message_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE tool_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        tool_call_id TEXT NOT NULL,
        name TEXT NOT NULL,
        output TEXT,
        error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        type TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        payload TEXT NOT NULL
      );
    `);
    old.close();

    const migrated = new SessionStore(path);
    try {
      const sessionId = migrated.createSession();
      const task = new Task('task-old', 'an old task');
      migrated.saveTask(task, sessionId);

      migrated.markTaskResumed(task.id);
      expect(migrated.listTasks(sessionId)[0]?.resumedAt).toBeInstanceOf(Date);
    } finally {
      migrated.close();
    }
  });

  it('opens a database that another process already migrated', async () => {
    const path = join(workspace, 'shared.db');

    const first = new SessionStore(path);
    first.close();

    // The second opening finds the column in place: the migration does not
    // try to add it again.
    const second = new SessionStore(path);
    try {
      const sessionId = second.createSession();
      expect(second.listTasks(sessionId)).toEqual([]);
    } finally {
      second.close();
    }
  });
});
