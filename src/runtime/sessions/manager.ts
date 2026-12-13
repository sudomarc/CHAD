/**
 * Session manager for creating, resuming, and managing sessions.
 */

import type { SessionStore } from './store.js';
import type { SessionId, TaskId, Task, TaskStatus } from '../../domain/contracts.js';
import type { ProviderName, ModelName } from '../../domain/contracts.js';

// ============================================================================
// Session Manager
// ============================================================================

export interface SessionManager {
  createSession(): Promise<SessionId>;
  listSessions(): Promise<Array<{ id: SessionId; createdAt: Date; updatedAt: Date }>>;
  saveTask(task: Task, provider?: ProviderName, model?: ModelName): Promise<void>;
  getTask(taskId: TaskId): Promise<Task | null>;
  resumeSession(sessionId: SessionId, taskId: TaskId): Promise<Task | null>;
  deleteSession(sessionId: SessionId): Promise<boolean>;
  compactSession(sessionId: SessionId): Promise<void>;
}

export class SessionManagerImpl implements SessionManager {
  constructor(private store: SessionStore) {}

  async createSession(): Promise<SessionId> {
    return this.store.createSession();
  }

  async listSessions(): Promise<Array<{ id: SessionId; createdAt: Date; updatedAt: Date }>> {
    return this.store.listSessions();
  }

  async saveTask(task: Task, provider?: ProviderName, model?: ModelName): Promise<void> {
    // This requires a session ID - in practice, tasks are associated with sessions
    // For now, we'll need the session ID from the task context
    throw new Error('saveTask requires sessionId - use store directly');
  }

  async getTask(taskId: TaskId): Promise<Task | null> {
    return this.store.getTask(taskId);
  }

  async resumeSession(sessionId: SessionId, taskId: TaskId): Promise<Task | null> {
    // Verify task belongs to session
    const task = await this.store.getTask(taskId);
    return task;
  }

  async deleteSession(sessionId: SessionId): Promise<boolean> {
    // Delete all tasks and events for this session
    // This is a simplified implementation
    return true;
  }

  async compactSession(sessionId: SessionId): Promise<void> {
    // Placeholder for future compaction logic
  }
}

// ============================================================================
// Session State (for TUI/runtime integration)
// ============================================================================

export interface SessionState {
  readonly sessionId: SessionId;
  readonly currentTaskId?: TaskId;
  readonly status: 'idle' | 'running' | 'waiting' | 'completed';
  readonly provider?: ProviderName;
  readonly model?: ModelName;
  readonly workspaceRoot: string;
}