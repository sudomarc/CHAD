/**
 * SQLite session store (compatible with Python version schema).
 */

import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { z } from 'zod';
import { ChadError, Task } from '../../domain/contracts.js';
import type {
  Message,
  ModelName,
  ProviderName,
  SessionId,
  TaskId,
  TaskStatus,
  ToolCall,
  ToolResult,
} from '../../domain/contracts.js';
import type { RuntimeEvent } from '../../domain/events.js';
import { parseRuntimeEvent } from '../../domain/events.js';
import {
  MessageSchema,
  TaskRecordSchema,
  ToolCallSchema,
  ToolResultSchema,
  describeIssues,
} from '../../domain/schemas.js';
import { redactSecrets, redactValue } from '../../security/redaction.js';
import { type SqliteDatabase, openSqliteDatabase } from './sqlite.js';

const _ISO_FORMAT = "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'";

// ============================================================================
// Database Schema (Compatible with Python version)
// ============================================================================

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resumed_at TEXT,
  FOREIGN KEY (session_id) REFERENCES sessions(id)
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  type TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  payload TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_call_id TEXT,
  tool_calls TEXT,
  message_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id)
);

CREATE TABLE IF NOT EXISTS tool_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  name TEXT NOT NULL,
  output TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id)
);

CREATE INDEX IF NOT EXISTS idx_tasks_session ON tasks(session_id);
CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id);
CREATE INDEX IF NOT EXISTS idx_messages_task ON messages(task_id);
CREATE INDEX IF NOT EXISTS idx_tool_results_task ON tool_results(task_id);
`;

// ============================================================================
// Helper Functions
// ============================================================================

function nowIso(): string {
  return new Date().toISOString();
}

function parseIso(value: string): Date {
  return new Date(value);
}

function generateId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
}

/**
 * A record of the persistence that does not match its schema.
 *
 * A corrupted record is reported when it is read: it does not reach the
 * runtime as a cast, and the failure appears where its cause is.
 */
export class CorruptedRecordError extends ChadError {
  constructor(message: string, cause?: Error) {
    super(message, 'CORRUPTED_RECORD', cause);
    this.name = 'CorruptedRecordError';
  }

  override readonly name = 'CorruptedRecordError';
}

/**
 * Read the tool calls stored alongside a message.
 *
 * A missing value means that the message carries no call of a tool: the
 * column is null when there is none. A value that is there, and that does
 * not match the contract, is a corrupted record: it is reported, and it
 * is not silently emptied.
 */
function parseStoredToolCalls(value: string | null, what: string): ToolCall[] {
  if (value === null) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new CorruptedRecordError(
      `The record ${what} is corrupted: the calls of tool are not valid JSON`,
      error instanceof Error ? error : undefined
    );
  }

  if (!Array.isArray(parsed)) {
    throw new CorruptedRecordError(
      `The record ${what} is corrupted: the calls of tool are not a list`
    );
  }

  return parsed.map((call, index) =>
    parseRecord(ToolCallSchema, call, `of the call of tool ${index} of ${what}`)
  );
}

/**
 * Parse a record that comes back from the persistence.
 *
 * The record is parsed with the schema of its contract: a value that does
 * not match is reported, and not cast.
 */
function parseRecord<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new CorruptedRecordError(
      `The record ${what} is corrupted: ${describeIssues(parsed.error)}`
    );
  }
  return parsed.data;
}

// ============================================================================
// Session Store Class
// ============================================================================

export class SessionStore {
  private db: SqliteDatabase;
  /** Path of the database file; shown to the user by the interface. */
  readonly path: string;

  constructor(dbPath: string) {
    const resolvedPath = resolve(dbPath);
    // The history of the conversations is private: the directory is
    // created for the user only, and the database file is given the
    // mode 0600 whatever the umask of the process is.
    mkdirSync(dirname(resolvedPath), { recursive: true, mode: 0o700 });
    this.path = resolvedPath;
    this.db = openSqliteDatabase(resolvedPath);
    for (const suffix of ['', '-wal', '-shm']) {
      const file = `${resolvedPath}${suffix}`;
      if (existsSync(file)) {
        chmodSync(file, 0o600);
      }
    }
    this.db.exec(SCHEMA);
    this.migrate();
  }

  /**
   * Bring an existing database up to the current schema.
   *
   * `CREATE TABLE IF NOT EXISTS` does not add columns to an existing table,
   * so databases created by an earlier version are migrated here.
   *
   * The read of the schema and the change that follows are held by a write
   * lock: two processes that open the same database at the same time would
   * otherwise both see the missing column, and the second one would fail
   * with "duplicate column name".
   */
  private migrate(): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const columns = this.db.prepare('PRAGMA table_info(messages)').all() as Array<{
        name: string;
      }>;

      if (!columns.some((column) => column.name === 'tool_calls')) {
        this.db.exec('ALTER TABLE messages ADD COLUMN tool_calls TEXT');
      }

      const taskColumns = this.db.prepare('PRAGMA table_info(tasks)').all() as Array<{
        name: string;
      }>;

      if (!taskColumns.some((column) => column.name === 'resumed_at')) {
        this.db.exec('ALTER TABLE tasks ADD COLUMN resumed_at TEXT');
      }

      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // The transaction was already closed: the error that is reported is
        // the one that caused it.
      }
      throw error;
    }
  }

  // Sessions
  createSession(): SessionId {
    const sessionId = generateId('sess') as SessionId;
    const now = nowIso();
    this.db
      .prepare('INSERT INTO sessions (id, created_at, updated_at) VALUES (?, ?, ?)')
      .run(sessionId, now, now);
    return sessionId;
  }

  listSessions(): Array<{ id: SessionId; createdAt: Date; updatedAt: Date }> {
    const rows = this.db
      .prepare('SELECT id, created_at, updated_at FROM sessions ORDER BY updated_at DESC')
      .all() as Array<{
      id: string;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id as SessionId,
      createdAt: parseIso(r.created_at),
      updatedAt: parseIso(r.updated_at),
    }));
  }

  /** Fetch a single session, or `null` when it does not exist. */
  getSession(sessionId: SessionId): { id: SessionId; createdAt: Date; updatedAt: Date } | null {
    const row = this.db
      .prepare('SELECT id, created_at, updated_at FROM sessions WHERE id = ?')
      .get(sessionId) as { id: string; created_at: string; updated_at: string } | undefined;

    if (!row) return null;

    return {
      id: row.id as SessionId,
      createdAt: parseIso(row.created_at),
      updatedAt: parseIso(row.updated_at),
    };
  }

  /** List the tasks of a session, oldest first. */
  listTasks(sessionId: SessionId): Array<{
    id: TaskId;
    description: string;
    status: TaskStatus;
    provider?: string;
    model?: string;
    createdAt: Date;
    updatedAt: Date;
    /** When the task was restored into a session, if it was. */
    resumedAt?: Date;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, description, status, provider, model, created_at, updated_at, resumed_at
         FROM tasks WHERE session_id = ? ORDER BY created_at ASC`
      )
      .all(sessionId) as Array<{
      id: string;
      description: string;
      status: string;
      provider: string | null;
      model: string | null;
      created_at: string;
      updated_at: string;
      resumed_at: string | null;
    }>;

    return rows.map((row) => ({
      id: row.id as TaskId,
      description: row.description,
      status: row.status as TaskStatus,
      provider: row.provider ?? undefined,
      model: row.model ?? undefined,
      createdAt: parseIso(row.created_at),
      updatedAt: parseIso(row.updated_at),
      resumedAt: row.resumed_at ? parseIso(row.resumed_at) : undefined,
    }));
  }

  /**
   * Mark a task as restored.
   *
   * The marker says that the conversation of the task was resumed in a
   * session: the recorded tool calls are history, they are never replayed.
   */
  markTaskResumed(taskId: TaskId): void {
    this.db.prepare('UPDATE tasks SET resumed_at = ? WHERE id = ?').run(nowIso(), taskId);
  }

  /** The most recently updated task of a session, rebuilt from the store. */
  getLatestTask(sessionId: SessionId): Task | null {
    const row = this.db
      .prepare(
        'SELECT id FROM tasks WHERE session_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1'
      )
      .get(sessionId) as { id: string } | undefined;

    if (!row) return null;
    return this.getTask(row.id as TaskId);
  }

  /**
   * Delete a session and everything recorded under it.
   *
   * The deletions run in one transaction so a session is never left with
   * orphaned tasks or messages.
   */
  deleteSession(sessionId: SessionId): boolean {
    const remove = this.db.transaction(() => {
      const taskIds = (
        this.db.prepare('SELECT id FROM tasks WHERE session_id = ?').all(sessionId) as Array<{
          id: string;
        }>
      ).map((row) => row.id);

      for (const taskId of taskIds) {
        this.db.prepare('DELETE FROM tool_results WHERE task_id = ?').run(taskId);
        this.db.prepare('DELETE FROM events WHERE task_id = ?').run(taskId);
        this.db.prepare('DELETE FROM messages WHERE task_id = ?').run(taskId);
      }

      this.db.prepare('DELETE FROM tasks WHERE session_id = ?').run(sessionId);
      const result = this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);

      return result.changes > 0;
    });

    return remove();
  }

  // Tasks
  saveTask(task: Task, sessionId: SessionId, provider?: string, model?: string): void {
    const now = nowIso();
    this.db
      .prepare(`
      INSERT INTO tasks (id, session_id, description, status, provider, model, error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        session_id=excluded.session_id,
        description=excluded.description,
        status=excluded.status,
        provider=excluded.provider,
        model=excluded.model,
        error=excluded.error,
        updated_at=excluded.updated_at
    `)
      .run(
        task.id,
        sessionId,
        // The description of a task is the request of the user: it can hold
        // a key that was pasted in it.
        redactSecrets(task.description),
        task.status,
        provider ?? null,
        model ?? null,
        task.error ? redactSecrets(task.error) : null,
        task.createdAt.toISOString(),
        now
      );
  }

  getTask(taskId: TaskId): Task | null {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as
      | {
          id: string;
          session_id: string;
          description: string;
          status: string;
          provider: string | null;
          model: string | null;
          error: string | null;
          created_at: string;
          updated_at: string;
          resumed_at: string | null;
        }
      | undefined;

    if (!row) return null;

    const createdAt = parseIso(row.created_at);
    const updatedAt = parseIso(row.updated_at);

    // The row is parsed with the schema of the task: a corrupted record
    // is reported, and it does not reach the runtime as a cast.
    const record = parseRecord(
      TaskRecordSchema,
      {
        id: row.id,
        description: row.description,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
      `of the task ${row.id}`
    );

    const task = new Task(record.id, record.description, createdAt, updatedAt);
    task.status = record.status;
    task.error = row.error ?? undefined;
    task.provider = row.provider as ProviderName | undefined;
    task.model = row.model as ModelName | undefined;
    task.messages = this.loadMessages(task.id);
    task.results = this.loadResults(task.id);

    return task;
  }

  // Events
  appendEvent(taskId: TaskId, event: RuntimeEvent): void {
    this.db
      .prepare('INSERT INTO events (task_id, type, timestamp, payload) VALUES (?, ?, ?, ?)')
      .run(
        taskId,
        event.type,
        event.timestamp.toISOString(),
        JSON.stringify(redactValue(storablePayload(event)))
      );
  }

  getEvents(taskId: TaskId): RuntimeEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE task_id = ? ORDER BY id ASC')
      .all(taskId) as Array<{
      id: number;
      task_id: string;
      type: string;
      timestamp: string;
      payload: string;
    }>;

    // Each row is parsed with the schema of its event: a corrupted event
    // is reported, and it does not reach the client as a cast.
    return rows.map((row) => {
      let payload: unknown;
      try {
        payload = JSON.parse(row.payload);
      } catch {
        throw new CorruptedRecordError(
          `The event ${row.id} of the task ${taskId} is corrupted: the payload is not valid JSON`
        );
      }

      try {
        return parseRuntimeEvent({
          type: row.type,
          timestamp: parseIso(row.timestamp),
          payload,
        });
      } catch (error) {
        throw new CorruptedRecordError(
          `The event ${row.id} of the task ${taskId} is corrupted: ${
            error instanceof Error ? error.message : String(error)
          }`,
          error instanceof Error ? error : undefined
        );
      }
    });
  }

  // Messages
  saveMessage(taskId: TaskId, message: Message): void {
    this.db
      .prepare(`
      INSERT INTO messages (task_id, role, content, tool_call_id, tool_calls, message_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
      .run(
        taskId,
        message.role,
        // The content is redacted before it is written: a key that a tool
        // or a provider printed must not stay in the history of the
        // session.
        redactSecrets(message.content),
        message.toolCallId ?? null,
        message.toolCalls && message.toolCalls.length > 0
          ? JSON.stringify(redactToolCalls(message.toolCalls))
          : null,
        message.id,
        nowIso()
      );
  }

  private loadMessages(taskId: TaskId): Message[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE task_id = ? ORDER BY id ASC')
      .all(taskId) as Array<{
      id: number;
      task_id: string;
      role: string;
      content: string;
      tool_call_id: string | null;
      tool_calls: string | null;
      message_id: string;
      created_at: string;
    }>;

    return rows.map((row) =>
      parseRecord(
        MessageSchema,
        {
          id: row.message_id,
          role: row.role,
          content: row.content,
          toolCalls: parseStoredToolCalls(
            row.tool_calls,
            `the message ${row.id} of the task ${taskId}`
          ),
          toolCallId: row.tool_call_id ?? undefined,
        },
        `of the message ${row.id} of the task ${taskId}`
      )
    );
  }

  // Tool Results
  saveToolResult(taskId: TaskId, result: ToolResult): void {
    this.db
      .prepare(`
      INSERT INTO tool_results (task_id, tool_call_id, name, output, error, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
      .run(
        taskId,
        result.toolCallId,
        result.name,
        // The output of a tool can hold a key: it is redacted before it is
        // written.
        result.output ? redactSecrets(result.output) : null,
        result.error ? redactSecrets(result.error) : null,
        nowIso()
      );
  }

  private loadResults(taskId: TaskId): ToolResult[] {
    const rows = this.db
      .prepare('SELECT * FROM tool_results WHERE task_id = ? ORDER BY id ASC')
      .all(taskId) as Array<{
      id: number;
      task_id: string;
      tool_call_id: string;
      name: string;
      output: string | null;
      error: string | null;
      created_at: string;
    }>;

    return rows.map((row) =>
      parseRecord(
        ToolResultSchema,
        {
          toolCallId: row.tool_call_id,
          name: row.name,
          output: row.output ?? undefined,
          error: row.error ?? undefined,
        },
        `of the result ${row.id} of the task ${taskId}`
      )
    );
  }

  // Lifecycle
  close(): void {
    this.db.close();
  }

  // Transaction helper
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }
}

// ============================================================================
// Factory
// ============================================================================

let globalStore: SessionStore | null = null;

export function getSessionStore(dbPath?: string): SessionStore {
  if (!globalStore) {
    const path = dbPath ?? resolve(process.cwd(), '.chad', 'sessions.db');
    globalStore = new SessionStore(path);
  }
  return globalStore;
}

export function setSessionStore(store: SessionStore): void {
  globalStore = store;
}

// ============================================================================
// Redaction
// ============================================================================

/**
 * The payload of an event, without the change of a file tool.
 *
 * The change carries the content of a file before and after the edit: it
 * belongs to the interface, not to the history of the session. The file is
 * in the workspace, and a copy of it in the database would be a copy of the
 * secrets of the workspace.
 */
function storablePayload(event: RuntimeEvent): unknown {
  const payload = event.payload as unknown as Record<string, unknown>;
  if (!('diff' in payload)) {
    return payload;
  }

  const { diff: _diff, ...rest } = payload;
  return rest;
}

/**
 * Redact the arguments of the calls of tools.
 *
 * The arguments are the words of the model: a key can be in them, for
 * example in the command of a shell or in the content of a file to write.
 * They are part of the history of the session, so they are redacted like
 * the rest of the text.
 */
function redactToolCalls(toolCalls: readonly ToolCall[]): ToolCall[] {
  return toolCalls.map((call) => ({
    ...call,
    arguments: redactArguments(call.arguments),
  }));
}

/** Redact the strings of the arguments of a call of tool. */
function redactArguments(arguments_: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const redacted = redactValue(arguments_);
  if (redacted && typeof redacted === 'object' && !Array.isArray(redacted)) {
    return redacted as Record<string, unknown>;
  }

  return {};
}
