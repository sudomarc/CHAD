/**
 * Runtime event types for the agent loop.
 * These events are emitted by the AgentLoop and consumed by the TUI, CLI, or other clients.
 */

import type {
  ModelName,
  ProviderName,
  TaskId,
  TaskReport,
  TaskStatus,
  ToolCallId,
  ToolDiff,
} from './contracts.js';

// ============================================================================
// Event Types
// ============================================================================

export type RuntimeEventType =
  | 'user_message_accepted'
  | 'model_request_started'
  | 'model_stream_chunk'
  | 'model_response_received'
  | 'tool_requested'
  | 'permission_required'
  | 'tool_completed'
  | 'iteration_completed'
  | 'task_finished'
  | 'task_failed'
  | 'task_cancelled';

// ============================================================================
// Payload Types
// ============================================================================

export interface UserMessageAcceptedPayload {
  readonly task: string;
  readonly taskId: TaskId;
}

export interface ModelRequestStartedPayload {
  readonly request: number;
  readonly model: ModelName;
  readonly provider: ProviderName;
  readonly messagesCount: number;
  readonly toolsCount: number;
}

export interface ModelStreamChunkPayload {
  readonly text: string;
}

export interface ModelResponseReceivedPayload {
  readonly request: number;
  readonly toolCalls: number;
  readonly contentLength: number;
  readonly content?: string;
  readonly error?: string;
  readonly usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
}

export interface ToolRequestedPayload {
  readonly tool: string;
  readonly toolCallId: ToolCallId;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface PermissionRequiredPayload {
  readonly tool: string;
  readonly toolCallId: ToolCallId;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly risk: 'read' | 'write' | 'execute' | 'dangerous';
  /** `ask` waits for an interactive decision; `deny` is refused by policy. */
  readonly decision: 'ask' | 'deny';
}

export interface ToolCompletedPayload {
  readonly tool: string;
  readonly toolCallId: ToolCallId;
  readonly ok: boolean;
  readonly error?: string;
  /** Tool output, truncated to a preview length for transport. */
  readonly output?: string;
  /** Full length of the tool output, in characters. */
  readonly outputLength?: number;
  /** The change the tool made to a file, when it made one. */
  readonly diff?: ToolDiff;
  readonly durationMs: number;
}

export interface IterationCompletedPayload {
  readonly iteration: number;
  readonly toolCallsInIteration: number;
  readonly remainingBudget: {
    readonly iterations: number;
    readonly requests: number;
    readonly toolCalls: number;
  };
}

export interface TaskFinishedPayload {
  readonly report: TaskReport;
}

export interface TaskFailedPayload {
  readonly taskId: TaskId;
  readonly error: string;
  readonly status: TaskStatus;
}

export interface TaskCancelledPayload {
  readonly taskId: TaskId;
  readonly reason: string;
}

// ============================================================================
// Event Map and Discriminated Union
// ============================================================================

export interface RuntimeEventMap {
  user_message_accepted: UserMessageAcceptedPayload;
  model_request_started: ModelRequestStartedPayload;
  model_stream_chunk: ModelStreamChunkPayload;
  model_response_received: ModelResponseReceivedPayload;
  tool_requested: ToolRequestedPayload;
  permission_required: PermissionRequiredPayload;
  tool_completed: ToolCompletedPayload;
  iteration_completed: IterationCompletedPayload;
  task_finished: TaskFinishedPayload;
  task_failed: TaskFailedPayload;
  task_cancelled: TaskCancelledPayload;
}

/**
 * A runtime event. The default type parameter is the union of every event, so
 * `event.payload` is narrowed by switching on `event.type`.
 */
export type RuntimeEvent<T extends RuntimeEventType = RuntimeEventType> = T extends RuntimeEventType
  ? {
      readonly type: T;
      readonly timestamp: Date;
      readonly payload: RuntimeEventMap[T];
    }
  : never;

// ============================================================================
// Type Guards
// ============================================================================

export function isUserMessageAccepted(
  event: RuntimeEvent
): event is RuntimeEvent<'user_message_accepted'> {
  return event.type === 'user_message_accepted';
}

export function isModelRequestStarted(
  event: RuntimeEvent
): event is RuntimeEvent<'model_request_started'> {
  return event.type === 'model_request_started';
}

export function isModelStreamChunk(
  event: RuntimeEvent
): event is RuntimeEvent<'model_stream_chunk'> {
  return event.type === 'model_stream_chunk';
}

export function isModelResponseReceived(
  event: RuntimeEvent
): event is RuntimeEvent<'model_response_received'> {
  return event.type === 'model_response_received';
}

export function isToolRequested(event: RuntimeEvent): event is RuntimeEvent<'tool_requested'> {
  return event.type === 'tool_requested';
}

export function isPermissionRequired(
  event: RuntimeEvent
): event is RuntimeEvent<'permission_required'> {
  return event.type === 'permission_required';
}

export function isToolCompleted(event: RuntimeEvent): event is RuntimeEvent<'tool_completed'> {
  return event.type === 'tool_completed';
}

export function isIterationCompleted(
  event: RuntimeEvent
): event is RuntimeEvent<'iteration_completed'> {
  return event.type === 'iteration_completed';
}

export function isTaskFinished(event: RuntimeEvent): event is RuntimeEvent<'task_finished'> {
  return event.type === 'task_finished';
}

export function isTaskFailed(event: RuntimeEvent): event is RuntimeEvent<'task_failed'> {
  return event.type === 'task_failed';
}

export function isTaskCancelled(event: RuntimeEvent): event is RuntimeEvent<'task_cancelled'> {
  return event.type === 'task_cancelled';
}

// ============================================================================
// Event Factory Functions
// ============================================================================

export function createUserMessageAccepted(
  task: string,
  taskId: TaskId
): RuntimeEvent<'user_message_accepted'> {
  return {
    type: 'user_message_accepted',
    timestamp: new Date(),
    payload: { task, taskId },
  };
}

export function createModelRequestStarted(
  request: number,
  model: ModelName,
  provider: ProviderName,
  messagesCount: number,
  toolsCount: number
): RuntimeEvent<'model_request_started'> {
  return {
    type: 'model_request_started',
    timestamp: new Date(),
    payload: { request, model, provider, messagesCount, toolsCount },
  };
}

export function createModelStreamChunk(text: string): RuntimeEvent<'model_stream_chunk'> {
  return {
    type: 'model_stream_chunk',
    timestamp: new Date(),
    payload: { text },
  };
}

export function createModelResponseReceived(
  request: number,
  toolCalls: number,
  contentLength: number,
  error?: string,
  usage?: { inputTokens: number; outputTokens: number },
  content?: string
): RuntimeEvent<'model_response_received'> {
  return {
    type: 'model_response_received',
    timestamp: new Date(),
    payload: { request, toolCalls, contentLength, error, usage, content },
  };
}

export function createToolRequested(
  tool: string,
  toolCallId: ToolCallId,
  arguments_: Readonly<Record<string, unknown>>
): RuntimeEvent<'tool_requested'> {
  return {
    type: 'tool_requested',
    timestamp: new Date(),
    payload: { tool, toolCallId, arguments: arguments_ },
  };
}

export function createPermissionRequired(
  tool: string,
  toolCallId: ToolCallId,
  arguments_: Readonly<Record<string, unknown>>,
  risk: 'read' | 'write' | 'execute' | 'dangerous',
  decision: 'ask' | 'deny' = 'ask'
): RuntimeEvent<'permission_required'> {
  return {
    type: 'permission_required',
    timestamp: new Date(),
    payload: { tool, toolCallId, arguments: arguments_, risk, decision },
  };
}

export function createToolCompleted(
  tool: string,
  toolCallId: ToolCallId,
  ok: boolean,
  durationMs: number,
  error?: string,
  output?: string,
  outputLength?: number
): RuntimeEvent<'tool_completed'> {
  return {
    type: 'tool_completed',
    timestamp: new Date(),
    payload: { tool, toolCallId, ok, error, output, outputLength, durationMs },
  };
}

export function createIterationCompleted(
  iteration: number,
  toolCallsInIteration: number,
  remainingBudget: { iterations: number; requests: number; toolCalls: number }
): RuntimeEvent<'iteration_completed'> {
  return {
    type: 'iteration_completed',
    timestamp: new Date(),
    payload: { iteration, toolCallsInIteration, remainingBudget },
  };
}

export function createTaskFinished(report: TaskReport): RuntimeEvent<'task_finished'> {
  return {
    type: 'task_finished',
    timestamp: new Date(),
    payload: { report },
  };
}

export function createTaskFailed(
  taskId: TaskId,
  error: string,
  status: TaskStatus
): RuntimeEvent<'task_failed'> {
  return {
    type: 'task_failed',
    timestamp: new Date(),
    payload: { taskId, error, status },
  };
}

export function createTaskCancelled(
  taskId: TaskId,
  reason: string
): RuntimeEvent<'task_cancelled'> {
  return {
    type: 'task_cancelled',
    timestamp: new Date(),
    payload: { taskId, reason },
  };
}

// ============================================================================
// Event Listener Type
// ============================================================================

export type EventListener = (event: RuntimeEvent) => void | Promise<void>;

/** A destination for runtime events (the agent loop only emits to it). */
export interface EventSink {
  emit(event: RuntimeEvent): Promise<void>;
}

export interface EventEmitter extends EventSink {
  on(listener: EventListener): () => void;
}

// ============================================================================
// Simple In-Memory Event Bus
// ============================================================================

export class EventBus implements EventEmitter {
  private listeners: Set<EventListener> = new Set();

  on(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async emit(event: RuntimeEvent): Promise<void> {
    const promises: Promise<void>[] = [];
    for (const listener of this.listeners) {
      try {
        const result = listener(event);
        if (result instanceof Promise) {
          promises.push(result);
        }
      } catch (error) {
        console.error('Event listener error:', error);
      }
    }

    const results = await Promise.allSettled(promises);
    for (const result of results) {
      if (result.status === 'rejected') {
        console.error('Event listener failed:', result.reason);
      }
    }
  }

  getListenerCount(): number {
    return this.listeners.size;
  }
}
