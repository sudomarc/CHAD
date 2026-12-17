/**
 * Core domain contracts for CHAD TypeScript runtime.
 *
 * The schemas of the contracts are the source of the types: they live in
 * `schemas.ts`, and the types are derived from them. This module holds the
 * behaviour that surrounds the contracts — the task, the errors — and
 * re-exports the types, so that the rest of the application imports them
 * from one place.
 */

import type {
  Message,
  MessageId,
  ModelName,
  ProviderName,
  SessionId,
  TaskId,
  TaskStatus,
  ToolCallId,
  ToolResult,
} from './schemas.js';

export type {
  ActionPerformed,
  Message,
  MessageId,
  ModelName,
  ProviderName,
  SessionId,
  TaskId,
  TaskReport,
  TaskStatus,
  ToolCall,
  ToolCallId,
  ToolDiff,
  ToolResult,
} from './schemas.js';

// ============================================================================
// Type Aliases (can be branded later)
// ============================================================================

export function taskId(id: string): TaskId {
  return id;
}
export function sessionId(id: string): SessionId {
  return id;
}
export function toolCallId(id: string): ToolCallId {
  return id;
}
export function messageId(id: string): MessageId {
  return id;
}
export function providerName(name: string): ProviderName {
  return name;
}
export function modelName(name: string): ModelName {
  return name;
}

// ============================================================================
// Result Type for Explicit Error Handling
// ============================================================================

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}
export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

export function isOk<T, E>(result: Result<T, E>): result is { ok: true; value: T } {
  return result.ok;
}

export function isErr<T, E>(result: Result<T, E>): result is { ok: false; error: E } {
  return !result.ok;
}

// ============================================================================
// Core Message Types
// ============================================================================

export type { Role } from './schemas.js';

// ============================================================================
// Task Status
// ============================================================================

const TERMINAL_STATUSES: readonly TaskStatus[] = ['completed', 'failed', 'cancelled'];

export function isTerminalStatus(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

// ============================================================================
// Valid Transitions
// ============================================================================

const VALID_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  pending: ['running'],
  running: ['waiting_for_permission', 'completed', 'failed', 'cancelled'],
  waiting_for_permission: ['running', 'cancelled', 'failed'],
  completed: [],
  failed: [],
  cancelled: [],
};

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}

// ============================================================================
// Task Class (Mutable for Runtime)
// ============================================================================

export class Task {
  readonly id: TaskId;
  readonly description: string;
  status: TaskStatus = 'pending';
  messages: Message[] = [];
  results: ToolResult[] = [];
  error?: string;
  readonly createdAt: Date;
  updatedAt: Date;
  provider?: ProviderName;
  model?: ModelName;

  constructor(id: TaskId, description: string, createdAt?: Date, updatedAt?: Date) {
    this.id = id;
    this.description = description;
    this.createdAt = createdAt ?? new Date();
    this.updatedAt = updatedAt ?? new Date();
  }

  isTerminal(): boolean {
    return isTerminalStatus(this.status);
  }

  transition(newStatus: TaskStatus): void {
    if (!canTransition(this.status, newStatus)) {
      throw new Error(`Invalid transition ${this.status} -> ${newStatus}`);
    }
    this.status = newStatus;
    this.updatedAt = new Date();
  }
}

// ============================================================================
// Loop Limits & Outcomes
// ============================================================================

export interface LoopLimits {
  readonly maxIterations: number;
  readonly maxRequests: number;
  readonly maxToolCalls: number;
  readonly maxWallClockSeconds: number;
  readonly maxOutputBytes: number;
}

export const DEFAULT_LOOP_LIMITS: LoopLimits = {
  maxIterations: 10,
  maxRequests: 20,
  maxToolCalls: 40,
  maxWallClockSeconds: 600,
  maxOutputBytes: 1_000_000,
};

/**
 * Check that the limits of a run are usable.
 *
 * The limits are checked where they are given to the runtime, so that
 * every entry point is covered: a limit that comes from a configuration
 * file is checked, and so is a limit that a caller builds by hand. A
 * limit must be positive and finite; the counts must be whole numbers.
 */
export function validateLoopLimits(limits: LoopLimits): LoopLimits {
  const counts: ReadonlyArray<keyof LoopLimits> = [
    'maxIterations',
    'maxRequests',
    'maxToolCalls',
    'maxOutputBytes',
  ];

  for (const name of counts) {
    const value = limits[name];
    if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
      throw new InvalidLimitError(
        `Invalid limit '${name}': expected a positive integer, got ${String(value)}`,
        name,
        value
      );
    }
  }

  // The wall clock is a duration: a fraction of a second is a limit
  // like any other.
  const wallClock = limits.maxWallClockSeconds;
  if (!Number.isFinite(wallClock) || wallClock <= 0) {
    throw new InvalidLimitError(
      `Invalid limit 'maxWallClockSeconds': expected a positive number of seconds, got ${String(wallClock)}`,
      'maxWallClockSeconds',
      wallClock
    );
  }

  return limits;
}

export type LoopOutcome =
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'waiting_for_permission'
  | 'stopped';

// ============================================================================
// Configuration
// ============================================================================

// TOML config (what's in chad.toml)
export interface TomlConfig {
  readonly provider?: ProviderName;
  readonly model?: ModelName;
  readonly maxIterations?: number;
  readonly maxRequests?: number;
  readonly maxToolCalls?: number;
  readonly maxWallClockSeconds?: number;
  readonly maxOutputBytes?: number;
  readonly logLevel?: LogLevel;
}

// Runtime config (includes workspace root)
export interface Config {
  readonly workspaceRoot: string;
  readonly provider?: ProviderName;
  readonly model?: ModelName;
  readonly maxIterations: number;
  readonly maxRequests: number;
  readonly maxToolCalls: number;
  readonly maxWallClockSeconds: number;
  readonly maxOutputBytes: number;
  readonly logLevel: LogLevel;
}

export type ConfigOutput = TomlConfig;

export type LogLevel = 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';

// ============================================================================
// Errors
// ============================================================================

export class ChadError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public override readonly cause?: Error
  ) {
    super(message);
    this.name = 'ChadError';
  }
}

export class ConfigError extends ChadError {
  constructor(message: string, cause?: Error) {
    super(message, 'CONFIG_ERROR', cause);
    this.name = 'ConfigError';
  }

  override readonly name = 'ConfigError';
}

/**
 * A limit that is not a budget.
 *
 * A limit of zero, a negative limit or an infinite limit does not bound
 * anything: it lets the run do whatever it wants, or stops it at once.
 * Both are mistakes, and a mistake in a budget must be reported, not
 * silently accepted.
 */
export class InvalidLimitError extends ChadError {
  constructor(
    message: string,
    public readonly limit: string,
    public readonly value: unknown
  ) {
    super(message, 'INVALID_LIMIT');
    this.name = 'InvalidLimitError';
  }

  override readonly name = 'InvalidLimitError';
}

/**
 * The kinds of failure a provider can report.
 *
 * The kind is the same for every provider: the runtime and the interface
 * decide what to do from it, and not from the text of a message, which
 * every provider writes in its own way.
 */
export type ProviderErrorKind =
  | 'authentication'
  | 'permission'
  | 'rate_limit'
  | 'timeout'
  | 'invalid_request'
  | 'invalid_response'
  | 'unavailable_model'
  | 'server'
  | 'network'
  | 'unknown';

export class ProviderError extends ChadError {
  constructor(
    message: string,
    public readonly provider: ProviderName,
    public readonly statusCode?: number,
    cause?: Error,
    public readonly kind: ProviderErrorKind = 'unknown'
  ) {
    super(message, 'PROVIDER_ERROR', cause);
    this.name = 'ProviderError';
  }

  override readonly name = 'ProviderError';
}

export class ToolError extends ChadError {
  constructor(
    message: string,
    public readonly tool: string,
    public readonly arguments_: Readonly<Record<string, unknown>>,
    cause?: Error
  ) {
    super(message, 'TOOL_ERROR', cause);
    this.name = 'ToolError';
  }

  override readonly name = 'ToolError';
}

export class PermissionDeniedError extends ChadError {
  constructor(
    message: string,
    public readonly tool: string,
    public readonly arguments_: Readonly<Record<string, unknown>>
  ) {
    super(message, 'PERMISSION_DENIED');
    this.name = 'PermissionDeniedError';
  }

  override readonly name = 'PermissionDeniedError';
}

export class CancellationError extends ChadError {
  constructor(message = 'Operation cancelled') {
    super(message, 'CANCELLED');
    this.name = 'CancellationError';
  }

  override readonly name = 'CancellationError';
}

export class ValidationError extends ChadError {
  constructor(
    message: string,
    public readonly field: string,
    public readonly value: unknown
  ) {
    super(message, 'VALIDATION_ERROR');
    this.name = 'ValidationError';
  }

  override readonly name = 'ValidationError';
}

// ============================================================================
// Utility Functions
// ============================================================================

export function newId(prefix = 'msg'): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
}

export function newTaskId(): TaskId {
  return taskId(newId('task'));
}
export function newSessionId(): SessionId {
  return sessionId(newId('sess'));
}
export function newToolCallId(): ToolCallId {
  return toolCallId(newId('tc'));
}
export function newMessageId(): MessageId {
  return messageId(newId('msg'));
}
