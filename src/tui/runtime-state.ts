/**
 * TUI runtime state.
 *
 * Pure state machine driven by `AgentLoop` runtime events. It contains no
 * React or Ink dependency so it can be unit tested directly.
 */

import type { LoopLimits } from '../domain/contracts.js';
import type { RuntimeEvent } from '../domain/events.js';
import type { Activity, BudgetState, RuntimeStateSnapshot, TranscriptEntry } from './types.js';

export interface RuntimeStateOptions {
  readonly provider?: string;
  readonly model?: string;
  readonly limits?: LoopLimits;
}

const DEFAULT_LIMITS: LoopLimits = {
  maxIterations: 10,
  maxRequests: 20,
  maxToolCalls: 40,
  maxWallClockSeconds: 600,
  maxOutputBytes: 1_000_000,
};

export class RuntimeStateStore {
  private entries: TranscriptEntry[] = [];
  private activity: Activity = 'idle';
  private running = false;
  private provider: string;
  private model?: string;
  private notice?: string;
  private sequence = 0;
  private streamingEntryId?: string;
  private limits: LoopLimits;
  private usedIterations = 0;
  private usedRequests = 0;
  private usedToolCalls = 0;

  constructor(options: RuntimeStateOptions = {}) {
    this.provider = options.provider ?? 'fake';
    this.model = options.model;
    this.limits = options.limits ?? DEFAULT_LIMITS;
  }

  get snapshot(): RuntimeStateSnapshot {
    return {
      entries: this.entries,
      activity: this.activity,
      budget: this.budget,
      running: this.running,
      provider: this.provider,
      model: this.model,
      notice: this.notice,
    };
  }

  get budget(): BudgetState {
    return {
      iterations: { used: this.usedIterations, total: this.limits.maxIterations },
      requests: { used: this.usedRequests, total: this.limits.maxRequests },
      toolCalls: { used: this.usedToolCalls, total: this.limits.maxToolCalls },
    };
  }

  // ==========================================================================
  // Mutations
  // ==========================================================================

  addUserMessage(content: string): void {
    this.entries.push({ kind: 'user', id: this.nextId('user'), content });
  }

  addSystemMessage(content: string): void {
    this.entries.push({ kind: 'system', id: this.nextId('system'), content });
  }

  addError(content: string): void {
    this.entries.push({ kind: 'error', id: this.nextId('error'), content });
  }

  clear(): void {
    this.entries = [];
    this.streamingEntryId = undefined;
    this.notice = undefined;
  }

  setProvider(provider: string): void {
    this.provider = provider;
  }

  setModel(model: string | undefined): void {
    this.model = model;
  }

  setNotice(notice: string | undefined): void {
    this.notice = notice;
  }

  setRunning(running: boolean): void {
    this.running = running;
    if (!running) {
      this.activity = 'idle';
    }
  }

  /**
   * End a turn that failed without a terminal event.
   *
   * The runtime publishes a terminal event for every run, but an error can
   * escape before it does. The state is cleared here, so the next turn does
   * not reuse the entry of the interrupted assistant message.
   */
  failTurn(error: string): void {
    this.running = false;
    this.activity = 'idle';
    this.streamingEntryId = undefined;
    this.addError(error);
  }

  // ==========================================================================
  // Event handling
  // ==========================================================================

  applyEvent(event: RuntimeEvent): void {
    switch (event.type) {
      case 'user_message_accepted':
        this.running = true;
        this.activity = 'thinking';
        break;

      case 'model_request_started':
        this.running = true;
        this.activity = 'thinking';
        this.usedRequests = Math.max(this.usedRequests, event.payload.request);
        break;

      case 'model_stream_chunk':
        this.activity = 'streaming';
        this.appendStreamText(event.payload.text);
        break;

      case 'model_response_received': {
        this.activity = 'thinking';
        this.usedRequests = Math.max(this.usedRequests, event.payload.request);
        if (event.payload.error) {
          this.addError(event.payload.error);
        }
        const content = event.payload.content ?? '';
        if (content) {
          this.finalizeAssistant(content);
        }
        break;
      }

      case 'tool_requested':
        this.activity = 'tool';
        this.usedToolCalls += 1;
        this.entries.push({
          kind: 'tool',
          id: this.nextId('tool'),
          toolCallId: event.payload.toolCallId,
          tool: event.payload.tool,
          args: event.payload.arguments,
          status: 'pending',
        });
        break;

      case 'permission_required':
        this.activity = 'tool';
        this.notice =
          event.payload.decision === 'deny'
            ? `Permission denied by policy for ${event.payload.tool}`
            : `Permission required for ${event.payload.tool}`;
        break;

      case 'tool_completed': {
        this.activity = 'thinking';
        this.notice = undefined;
        const index = this.findToolIndex(event.payload.toolCallId);
        if (index >= 0) {
          const entry = this.entries[index];
          if (entry && entry.kind === 'tool') {
            this.entries[index] = {
              ...entry,
              status: event.payload.ok ? 'ok' : 'error',
              output: event.payload.output,
              error: event.payload.error,
              durationMs: event.payload.durationMs,
            };
          }
        }
        break;
      }

      case 'iteration_completed':
        this.usedIterations = Math.max(this.usedIterations, event.payload.iteration);
        this.activity = 'thinking';
        break;

      case 'task_finished':
        this.running = false;
        this.activity = 'idle';
        this.streamingEntryId = undefined;
        this.addSystemMessage(
          `Task ${event.payload.report.taskId} ${event.payload.report.outcome} ` +
            `(${event.payload.report.iterations} iterations, ${event.payload.report.requests} requests, ` +
            `${event.payload.report.toolCalls} tool calls)`
        );
        break;

      case 'task_failed':
        this.running = false;
        this.activity = 'idle';
        this.streamingEntryId = undefined;
        this.addError(event.payload.error);
        break;

      case 'task_cancelled':
        this.running = false;
        this.activity = 'idle';
        this.streamingEntryId = undefined;
        this.addSystemMessage(`Task cancelled: ${event.payload.reason}`);
        break;
    }
  }

  // ==========================================================================
  // Internals
  // ==========================================================================

  private appendStreamText(text: string): void {
    if (!this.streamingEntryId) {
      const entry: TranscriptEntry = {
        kind: 'assistant',
        id: this.nextId('assistant'),
        content: text,
        streaming: true,
      };
      this.entries.push(entry);
      this.streamingEntryId = entry.id;
      return;
    }

    const index = this.entries.findIndex((entry) => entry.id === this.streamingEntryId);
    const entry = index >= 0 ? this.entries[index] : undefined;
    if (!entry || entry.kind !== 'assistant') {
      this.streamingEntryId = undefined;
      this.appendStreamText(text);
      return;
    }

    this.entries[index] = { ...entry, content: entry.content + text, streaming: true };
  }

  private finalizeAssistant(content: string): void {
    if (this.streamingEntryId) {
      const index = this.entries.findIndex((entry) => entry.id === this.streamingEntryId);
      const entry = index >= 0 ? this.entries[index] : undefined;
      if (entry && entry.kind === 'assistant') {
        this.entries[index] = { ...entry, content, streaming: false };
        this.streamingEntryId = undefined;
        return;
      }
      this.streamingEntryId = undefined;
    }

    this.entries.push({
      kind: 'assistant',
      id: this.nextId('assistant'),
      content,
      streaming: false,
    });
  }

  private findToolIndex(toolCallId: string): number {
    return this.entries.findIndex(
      (entry) => entry.kind === 'tool' && entry.toolCallId === toolCallId
    );
  }

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${this.sequence}`;
  }
}
