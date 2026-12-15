/**
 * Runtime event types for the agent loop.
 * These events are emitted by the AgentLoop and consumed by the TUI, CLI, or other clients.
 *
 * The payloads have a schema, and the types are derived from it: an event
 * that does not match its schema is refused where it is built, and not
 * three layers later, in a place that has nothing to do with its cause.
 */

import { z } from 'zod';
import { ChadError } from './contracts.js';
import type {
  ModelName,
  ProviderName,
  TaskId,
  TaskReport,
  TaskStatus,
  ToolCallId,
} from './contracts.js';
import {
  IterationCompletedPayloadSchema,
  ModelRequestStartedPayloadSchema,
  ModelResponseReceivedPayloadSchema,
  ModelStreamChunkPayloadSchema,
  PermissionRequiredPayloadSchema,
  TaskCancelledPayloadSchema,
  TaskFailedPayloadSchema,
  TaskFinishedPayloadSchema,
  ToolCompletedPayloadSchema,
  ToolRequestedPayloadSchema,
  UserMessageAcceptedPayloadSchema,
  describeIssues,
} from './schemas.js';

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

export type UserMessageAcceptedPayload = z.infer<typeof UserMessageAcceptedPayloadSchema>;
export type ModelRequestStartedPayload = z.infer<typeof ModelRequestStartedPayloadSchema>;
export type ModelStreamChunkPayload = z.infer<typeof ModelStreamChunkPayloadSchema>;
export type ModelResponseReceivedPayload = z.infer<typeof ModelResponseReceivedPayloadSchema>;
export type ToolRequestedPayload = z.infer<typeof ToolRequestedPayloadSchema>;
export type PermissionRequiredPayload = z.infer<typeof PermissionRequiredPayloadSchema>;
export type ToolCompletedPayload = z.infer<typeof ToolCompletedPayloadSchema>;
export type IterationCompletedPayload = z.infer<typeof IterationCompletedPayloadSchema>;
export type TaskFinishedPayload = z.infer<typeof TaskFinishedPayloadSchema>;
export type TaskFailedPayload = z.infer<typeof TaskFailedPayloadSchema>;
export type TaskCancelledPayload = z.infer<typeof TaskCancelledPayloadSchema>;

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
 * The schema of the payload of every event.
 *
 * The map is the one of the events: a payload that does not match the
 * schema of its event is refused.
 */
export const PAYLOAD_SCHEMAS = {
  user_message_accepted: UserMessageAcceptedPayloadSchema,
  model_request_started: ModelRequestStartedPayloadSchema,
  model_stream_chunk: ModelStreamChunkPayloadSchema,
  model_response_received: ModelResponseReceivedPayloadSchema,
  tool_requested: ToolRequestedPayloadSchema,
  permission_required: PermissionRequiredPayloadSchema,
  tool_completed: ToolCompletedPayloadSchema,
  iteration_completed: IterationCompletedPayloadSchema,
  task_finished: TaskFinishedPayloadSchema,
  task_failed: TaskFailedPayloadSchema,
  task_cancelled: TaskCancelledPayloadSchema,
} satisfies { [K in RuntimeEventType]: z.ZodType<RuntimeEventMap[K]> };

/**
 * The shape of a runtime event.
 *
 * The interface is the one of a single event; the union below is what the
 * clients receive, and it narrows by switching on `type`.
 */
export interface RuntimeEventShape<T extends RuntimeEventType = RuntimeEventType> {
  readonly type: T;
  readonly timestamp: Date;
  readonly payload: RuntimeEventMap[T];
}

/**
 * A runtime event. The default type parameter is the union of every event, so
 * `event.payload` is narrowed by switching on `event.type`.
 */
export type RuntimeEvent<T extends RuntimeEventType = RuntimeEventType> = T extends RuntimeEventType
  ? RuntimeEventShape<T>
  : never;

/**
 * An event that does not match its schema.
 *
 * The event is refused where it is built: a client must not receive an
 * event whose payload has the wrong shape.
 */
export class InvalidEventError extends ChadError {
  constructor(
    message: string,
    public readonly eventType: RuntimeEventType
  ) {
    super(message, 'INVALID_EVENT');
    this.name = 'InvalidEventError';
  }

  override readonly name = 'InvalidEventError';
}

/**
 * Build an event, and check its payload.
 *
 * The payload is parsed with the schema of the event: a payload of the
 * wrong shape is refused here, and not in the client that receives it.
 */
export function createRuntimeEvent<T extends RuntimeEventType>(
  type: T,
  payload: RuntimeEventMap[T],
  timestamp: Date = new Date()
): RuntimeEvent<T> {
  const parsed = PAYLOAD_SCHEMAS[type].safeParse(payload);
  if (!parsed.success) {
    throw new InvalidEventError(
      `The payload of the event '${type}' is invalid: ${describeIssues(parsed.error)}`,
      type
    );
  }

  return {
    type,
    timestamp,
    payload: parsed.data as RuntimeEventMap[T],
  } as RuntimeEventShape<T> as RuntimeEvent<T>;
}

/**
 * Check an event that comes back from the persistence.
 *
 * A corrupted event is reported when it is read: it does not reach the
 * client as a cast.
 */
export function parseRuntimeEvent(value: unknown): RuntimeEvent {
  const event = z
    .object({
      type: z.enum([
        'user_message_accepted',
        'model_request_started',
        'model_stream_chunk',
        'model_response_received',
        'tool_requested',
        'permission_required',
        'tool_completed',
        'iteration_completed',
        'task_finished',
        'task_failed',
        'task_cancelled',
      ]),
      timestamp: z.date(),
      payload: z.unknown(),
    })
    .safeParse(value);

  if (!event.success) {
    throw new InvalidEventError(
      `The event is invalid: ${describeIssues(event.error)}`,
      'task_failed'
    );
  }

  const payload = PAYLOAD_SCHEMAS[event.data.type].safeParse(event.data.payload);
  if (!payload.success) {
    throw new InvalidEventError(
      `The payload of the event '${event.data.type}' is invalid: ${describeIssues(payload.error)}`,
      event.data.type
    );
  }

  return {
    type: event.data.type,
    timestamp: event.data.timestamp,
    payload: payload.data,
  } as RuntimeEvent;
}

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

/*
 * Every factory goes through `createRuntimeEvent`: the payload is checked
 * against the schema of the event, so a payload of the wrong shape is
 * refused where the event is built.
 */

export function createUserMessageAccepted(
  task: string,
  taskId: TaskId
): RuntimeEvent<'user_message_accepted'> {
  return createRuntimeEvent('user_message_accepted', { task, taskId });
}

export function createModelRequestStarted(
  request: number,
  model: ModelName,
  provider: ProviderName,
  messagesCount: number,
  toolsCount: number
): RuntimeEvent<'model_request_started'> {
  return createRuntimeEvent('model_request_started', {
    request,
    model,
    provider,
    messagesCount,
    toolsCount,
  });
}

export function createModelStreamChunk(text: string): RuntimeEvent<'model_stream_chunk'> {
  return createRuntimeEvent('model_stream_chunk', { text });
}

export function createModelResponseReceived(
  request: number,
  toolCalls: number,
  contentLength: number,
  error?: string,
  usage?: { inputTokens: number; outputTokens: number },
  content?: string
): RuntimeEvent<'model_response_received'> {
  return createRuntimeEvent('model_response_received', {
    request,
    toolCalls,
    contentLength,
    error,
    usage,
    content,
  });
}

export function createToolRequested(
  tool: string,
  toolCallId: ToolCallId,
  arguments_: Readonly<Record<string, unknown>>
): RuntimeEvent<'tool_requested'> {
  return createRuntimeEvent('tool_requested', { tool, toolCallId, arguments: arguments_ });
}

export function createPermissionRequired(
  tool: string,
  toolCallId: ToolCallId,
  arguments_: Readonly<Record<string, unknown>>,
  risk: 'read' | 'write' | 'execute' | 'dangerous',
  decision: 'ask' | 'deny' = 'ask'
): RuntimeEvent<'permission_required'> {
  return createRuntimeEvent('permission_required', {
    tool,
    toolCallId,
    arguments: arguments_,
    risk,
    decision,
  });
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
  return createRuntimeEvent('tool_completed', {
    tool,
    toolCallId,
    ok,
    error,
    output,
    outputLength,
    durationMs,
  });
}

export function createIterationCompleted(
  iteration: number,
  toolCallsInIteration: number,
  remainingBudget: { iterations: number; requests: number; toolCalls: number }
): RuntimeEvent<'iteration_completed'> {
  return createRuntimeEvent('iteration_completed', {
    iteration,
    toolCallsInIteration,
    remainingBudget,
  });
}

export function createTaskFinished(report: TaskReport): RuntimeEvent<'task_finished'> {
  return createRuntimeEvent('task_finished', { report });
}

export function createTaskFailed(
  taskId: TaskId,
  error: string,
  status: TaskStatus
): RuntimeEvent<'task_failed'> {
  return createRuntimeEvent('task_failed', { taskId, error, status });
}

export function createTaskCancelled(
  taskId: TaskId,
  reason: string
): RuntimeEvent<'task_cancelled'> {
  return createRuntimeEvent('task_cancelled', { taskId, reason });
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
