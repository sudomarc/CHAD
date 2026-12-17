/**
 * Core domain contracts for CHAD TypeScript runtime.
 * Pure TypeScript types with no external dependencies.
 */

// ============================================================================
// Type Aliases (can be branded later)
// ============================================================================

export type TaskId = string;
export type SessionId = string;
export type ToolCallId = string;
export type MessageId = string;
export type ProviderName = string;
export type ModelName = string;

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

export type Role = 'user' | 'assistant' | 'system' | 'tool';

export interface Message {
  readonly id: MessageId;
  readonly role: Role;
  readonly content: string;
  readonly toolCalls?: readonly ToolCall[];
  readonly toolCallId?: ToolCallId;
}

export interface ToolCall {
  readonly id: ToolCallId;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /**
   * Set when the call cannot be executed, for example when the streamed
   * arguments are not valid JSON. The runtime reports the error as the
   * result of the call instead of running the tool.
   */
  readonly error?: string;
}

/**
 * The change a tool made to a file.
 *
 * The content before and after the change is carried by the result of the
 * tool, not by the text of the result: the conversation that is sent to the
 * model keeps the summary of the tool, and the interface can show the
 * changed lines without sending them twice.
 */
export interface ToolDiff {
  /** Path of the file, as the tool received it. */
  readonly path: string;
  /** Content of the file before the change; empty when the file was created. */
  readonly before: string;
  /** Content of the file after the change. */
  readonly after: string;
  /** True when a side of the change was cut because it was too large. */
  readonly truncated?: boolean;
  /**
   * True when the content before the change could not be read.
   *
   * A file that cannot be read can still be written: the change then says
   * that the previous content is unknown, instead of showing an empty file
   * that was never there.
   */
  readonly beforeUnavailable?: boolean;
}

export interface ToolResult {
  readonly toolCallId: ToolCallId;
  readonly name: string;
  readonly output?: string;
  readonly error?: string;
  /** The change the tool made to a file, when it made one. */
  readonly diff?: ToolDiff;
  /** The exit code of the process, when the tool ran one. */
  readonly exitCode?: number;
  /** The number of bytes of the output, before the bound of the tool. */
  readonly outputLength?: number;
  /** Whether the tool cut the output, and said so. */
  readonly truncated?: boolean;
  /**
   * The command that the tool ran, when it ran one.
   *
   * The report of a run names the checks that ran: the tool says what it
   * ran, and the runtime does not have to know the shape of the
   * arguments of every tool.
   */
  readonly command?: string;
}

// ============================================================================
// Task Status
// ============================================================================

export type TaskStatus =
  | 'pending'
  | 'running'
  | 'waiting_for_permission'
  | 'completed'
  | 'failed'
  | 'cancelled';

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

export interface ActionPerformed {
  readonly kind: 'model_request' | 'tool_call' | 'notice';
  readonly target: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface TaskReport {
  readonly taskId: TaskId;
  readonly status: TaskStatus;
  readonly outcome: LoopOutcome;
  readonly iterations: number;
  readonly requests: number;
  readonly toolCalls: number;
  readonly wallClockSeconds: number;
  readonly actions: readonly ActionPerformed[];
  readonly filesChanged: readonly string[];
  readonly checksRun: readonly string[];
  readonly unverified: readonly string[];
  readonly results: readonly ToolResult[];
  readonly error?: string;
}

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
