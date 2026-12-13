/**
 * Runtime event types for the agent loop.
 * These events are emitted by the AgentLoop and consumed by the TUI, CLI, or other clients.
 */

import type {
  TaskId,
  ToolCallId,
  TaskReport,
  TaskStatus,
  LoopOutcome,
  ProviderName,
  ModelName,
} from './contracts.js';

// ============================================================================
// Event Types
// ============================================================================

export type RuntimeEventType =
  | 'user_message_accepted'
  | 'model_request_started'
  | 'model_response_received'
  | 'tool_requested'
  | 'permission_required'
  | 'tool_completed'
  | 'iteration_completed'
  | 'task_finished'
  | 'task_failed'
  | 'task_cancelled';

export interface RuntimeEvent<T = unknown> {
  readonly type: RuntimeEventType;
  readonly timestamp: Date;
  readonly payload: T;
}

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

export interface ModelResponseReceivedPayload {
  readonly request: number;
  readonly toolCalls: number;
  readonly contentLength: number;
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
}

export interface ToolCompletedPayload {
  readonly tool: string;
  readonly toolCallId: ToolCallId;
  readonly ok: boolean;
  readonly error?: string;
  readonly outputLength?: number;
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
// Type Guards
// ============================================================================

export function isUserMessageAccepted(event: RuntimeEvent): event is RuntimeEvent<UserMessageAcceptedPayload> {
  return event.type === 'user_message_accepted';
}

export function isModelRequestStarted(event: RuntimeEvent): event is RuntimeEvent<ModelRequestStartedPayload> {
  return event.type === 'model_request_started';
}

export function isModelResponseReceived(event: RuntimeEvent): event is RuntimeEvent<ModelResponseReceivedPayload> {
  return event.type === 'model_response_received';
}

export function isToolRequested(event: RuntimeEvent): event is RuntimeEvent<ToolRequestedPayload> {
  return event.type === 'tool_requested';
}

export function isPermissionRequired(event: RuntimeEvent): event is RuntimeEvent<PermissionRequiredPayload> {
  return event.type === 'permission_required';
}

export function isToolCompleted(event: RuntimeEvent): event is RuntimeEvent<ToolCompletedPayload> {
  return event.type === 'tool_completed';
}

export function isIterationCompleted(event: RuntimeEvent): event is RuntimeEvent<IterationCompletedPayload> {
  return event.type === 'iteration_completed';
}

export function isTaskFinished(event: RuntimeEvent): event is RuntimeEvent<TaskFinishedPayload> {
  return event.type === 'task_finished';
}

export function isTaskFailed(event: RuntimeEvent): event is RuntimeEvent<TaskFailedPayload> {
  return event.type === 'task_failed';
}

export function isTaskCancelled(event: RuntimeEvent): event is RuntimeEvent<TaskCancelledPayload> {
  return event.type === 'task_cancelled';
}

// ============================================================================
// Event Factory Functions
// ============================================================================

export function createUserMessageAccepted(
  task: string,
  taskId: TaskId
): RuntimeEvent<UserMessageAcceptedPayload> {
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
): RuntimeEvent<ModelRequestStartedPayload> {
  return {
    type: 'model_request_started',
    timestamp: new Date(),
    payload: { request, model, provider, messagesCount, toolsCount },
  };
}

export function createModelResponseReceived(
  request: number,
  toolCalls: number,
  contentLength: number,
  error?: string,
  usage?: { inputTokens: number; outputTokens: number }
): RuntimeEvent<ModelResponseReceivedPayload> {
  return {
    type: 'model_response_received',
    timestamp: new Date(),
    payload: { request, toolCalls, contentLength, error, usage },
  };
}

export function createToolRequested(
  tool: string,
  toolCallId: ToolCallId,
  arguments_: Readonly<Record<string, unknown>>
): RuntimeEvent<ToolRequestedPayload> {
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
  risk: 'read' | 'write' | 'execute' | 'dangerous'
): RuntimeEvent<PermissionRequiredPayload> {
  return {
    type: 'permission_required',
    timestamp: new Date(),
    payload: { tool, toolCallId, arguments: arguments_, risk },
  };
}

export function createToolCompleted(
  tool: string,
  toolCallId: ToolCallId,
  ok: boolean,
  durationMs: number,
  error?: string,
  outputLength?: number
): RuntimeEvent<ToolCompletedPayload> {
  return {
    type: 'tool_completed',
    timestamp: new Date(),
    payload: { tool, toolCallId, ok, error, outputLength, durationMs },
  };
}

export function createIterationCompleted(
  iteration: number,
  toolCallsInIteration: number,
  remainingBudget: { iterations: number; requests: number; toolCalls: number }
): RuntimeEvent<IterationCompletedPayload> {
  return {
    type: 'iteration_completed',
    timestamp: new Date(),
    payload: { iteration, toolCallsInIteration, remainingBudget },
  };
}

export function createTaskFinished(report: TaskReport): RuntimeEvent<TaskFinishedPayload> {
  return {
    type: 'task_finished',
    timestamp: new Date(),
    payload: { report },
  };
}

export function createTaskFailed(taskId: TaskId, error: string, status: TaskStatus): RuntimeEvent<TaskFailedPayload> {
  return {
    type: 'task_failed',
    timestamp: new Date(),
    payload: { taskId, error, status },
  };
}

export function createTaskCancelled(taskId: TaskId, reason: string): RuntimeEvent<TaskCancelledPayload> {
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

export interface EventEmitter {
  on(listener: EventListener): () => void;
  emit(event: RuntimeEvent): Promise<void>;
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
    await Promise.allSettled(promises);
  }

  getListenerCount(): number {
    return this.listeners.size;
  }
}