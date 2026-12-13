/**
 * SQLite session store (compatible with Python version schema).
 */

import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Task } from '../../domain/contracts.js';
import type {
  SessionId,
  TaskId,
  TaskStatus,
  Message,
  ToolResult,
  ToolCallId,
  MessageId,
  Role,
  ProviderName,
  ModelName,
} from '../../domain/contracts.js';
import type { RuntimeEvent } from '../../domain/events.js';

const ISO_FORMAT = "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'";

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

// ============================================================================
// Session Store Class
// ============================================================================

export class SessionStore {
  private db: Database.Database;

  constructor(dbPath: string) {
    const resolvedPath = resolve(dbPath);
    mkdirSync(dirname(resolvedPath), { recursive: true });
    this.db = new Database(resolvedPath);
    this.db.exec(SCHEMA);
  }

  // Sessions
  createSession(): SessionId {
    const sessionId = generateId('sess') as SessionId;
    const now = nowIso();
    this.db.prepare('INSERT INTO sessions (id, created_at, updated_at) VALUES (?, ?, ?)')
      .run(sessionId, now, now);
    return sessionId;
  }

  listSessions(): Array<{ id: SessionId; createdAt: Date; updatedAt: Date }> {
    const rows = this.db.prepare('SELECT id, created_at, updated_at FROM sessions ORDER BY updated_at DESC').all() as Array<{
      id: string;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map(r => ({
      id: r.id as SessionId,
      createdAt: parseIso(r.created_at),
      updatedAt: parseIso(r.updated_at),
    }));
  }

  // Tasks
  saveTask(task: Task, sessionId: SessionId, provider?: string, model?: string): void {
    const now = nowIso();
    this.db.prepare(`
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
    `).run(
      task.id,
      sessionId,
      task.description,
      task.status,
      provider ?? null,
      model ?? null,
      task.error ?? null,
      task.createdAt.toISOString(),
      now,
    );
  }

  getTask(taskId: TaskId): Task | null {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as
      | { id: string; session_id: string; description: string; status: string; provider: string | null; model: string | null; error: string | null; created_at: string; updated_at: string }
      | undefined;

    if (!row) return null;

    const createdAt = parseIso(row.created_at);
    const updatedAt = parseIso(row.updated_at);
    const task = new Task(row.id as TaskId, row.description, createdAt, updatedAt);
    task.status = row.status as TaskStatus;
    task.error = row.error ?? undefined;
    task.provider = row.provider as ProviderName | undefined;
    task.model = row.model as ModelName | undefined;
    task.messages = this.loadMessages(task.id);
    task.results = this.loadResults(task.id);

    return task;
  }

  // Events
  appendEvent(taskId: TaskId, event: RuntimeEvent): void {
    this.db.prepare('INSERT INTO events (task_id, type, timestamp, payload) VALUES (?, ?, ?, ?)')
      .run(taskId, event.type, event.timestamp.toISOString(), JSON.stringify(event.payload));
  }

  getEvents(taskId: TaskId): RuntimeEvent[] {
    const rows = this.db.prepare('SELECT * FROM events WHERE task_id = ? ORDER BY id ASC').all(taskId) as Array<{
      id: number;
      task_id: string;
      type: string;
      timestamp: string;
      payload: string;
    }>;

    return rows.map(row => ({
      type: row.type as RuntimeEvent['type'],
      timestamp: parseIso(row.timestamp),
      payload: JSON.parse(row.payload),
    }));
  }

  // Messages
  saveMessage(taskId: TaskId, message: Message): void {
    this.db.prepare(`
      INSERT INTO messages (task_id, role, content, tool_call_id, message_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      taskId,
      message.role,
      message.content,
      message.toolCallId ?? null,
      message.id,
      nowIso(),
    );
  }

  private loadMessages(taskId: TaskId): Message[] {
    const rows = this.db.prepare('SELECT * FROM messages WHERE task_id = ? ORDER BY id ASC').all(taskId) as Array<{
      id: number;
      task_id: string;
      role: string;
      content: string;
      tool_call_id: string | null;
      message_id: string;
      created_at: string;
    }>;

    return rows.map(row => ({
      id: row.message_id as MessageId,
      role: row.role as Role,
      content: row.content,
      toolCalls: [],
      toolCallId: row.tool_call_id as ToolCallId | undefined,
    }));
  }

  // Tool Results
  saveToolResult(taskId: TaskId, result: ToolResult): void {
    this.db.prepare(`
      INSERT INTO tool_results (task_id, tool_call_id, name, output, error, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      taskId,
      result.toolCallId,
      result.name,
      result.output ?? null,
      result.error ?? null,
      nowIso(),
    );
  }

  private loadResults(taskId: TaskId): ToolResult[] {
    const rows = this.db.prepare('SELECT * FROM tool_results WHERE task_id = ? ORDER BY id ASC').all(taskId) as Array<{
      id: number;
      task_id: string;
      tool_call_id: string;
      name: string;
      output: string | null;
      error: string | null;
      created_at: string;
    }>;

    return rows.map(row => ({
      toolCallId: row.tool_call_id as ToolCallId,
      name: row.name,
      output: row.output ?? undefined,
      error: row.error ?? undefined,
      id: `res-${row.id}`,
    }));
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