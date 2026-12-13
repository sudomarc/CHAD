/**
 * Agent Loop - bounded observe/decide/act cycle.
 */

import type {
  Task,
  TaskId,
  TaskStatus,
  TaskReport,
  LoopLimits,
  LoopOutcome,
  ActionPerformed,
  Message,
  ToolCall,
  ToolResult,
  Role,
  ProviderName,
  ModelName,
} from '../domain/contracts.js';
import type { Provider, ToolSchema, ModelResponse } from '../gateway/contracts.js';
import type { Tool, ToolRegistry } from './tools/base.js';
import type { PermissionPolicy, SandboxPolicy } from './permissions/index.js';
import type { RuntimeEvent, EventEmitter } from '../domain/events.js';
import { EventBus } from '../domain/events.js';
import { newMessageId, newToolCallId, DEFAULT_LOOP_LIMITS } from '../domain/contracts.js';

// ============================================================================
// Agent Loop Types
// ============================================================================

export interface AgentLoopOptions {
  readonly task: Task;
  readonly provider: Provider;
  readonly registry: ToolRegistry;
  readonly model: ModelName;
  readonly policy: PermissionPolicy;
  readonly sandboxPolicy: SandboxPolicy;
  readonly limits: LoopLimits;
  readonly onEvent?: EventEmitter;
}

// ============================================================================
// Agent Loop Implementation
// ============================================================================

export class AgentLoop implements EventEmitter {
  private task: Task;
  private readonly provider: Provider;
  private readonly registry: ToolRegistry;
  private readonly model: ModelName;
  private readonly policy: PermissionPolicy;
  private readonly sandboxPolicy: SandboxPolicy;
  private readonly limits: LoopLimits;
  private readonly eventBus: EventBus;
  private readonly abortController: AbortController;

  private cancelled = false;
  private startTime = 0;
  private iterations = 0;
  private requests = 0;
  private toolCalls = 0;
  private actions: ActionPerformed[] = [];

  constructor(private options: AgentLoopOptions) {
    this.task = options.task;
    this.provider = options.provider;
    this.registry = options.registry;
    this.model = options.model;
    this.policy = options.policy;
    this.sandboxPolicy = options.sandboxPolicy;
    this.limits = options.limits;
    this.eventBus = new EventBus();
    this.abortController = new AbortController();

    // Forward events to external listener
    if (options.onEvent) {
      this.eventBus.on(async (event) => {
        await options.onEvent!.emit(event);
      });
    }
  }

  // ============================================================================
  // EventEmitter Implementation
  // ============================================================================

  on(listener: (event: RuntimeEvent) => void | Promise<void>): () => void {
    return this.eventBus.on(listener);
  }

  async emit(event: RuntimeEvent): Promise<void> {
    await this.eventBus.emit(event);
  }

  // ============================================================================
  // Control
  // ============================================================================

  cancel(): void {
    this.cancelled = true;
    this.abortController.abort();
  }

  getState(): { task: Task; cancelled: boolean; startTime: number; iterations: number; requests: number; toolCalls: number; actions: ActionPerformed[] } {
    return {
      task: this.task,
      cancelled: this.cancelled,
      startTime: this.startTime,
      iterations: this.iterations,
      requests: this.requests,
      toolCalls: this.toolCalls,
      actions: this.actions,
    };
  }

  // ============================================================================
  // Main Loop
  // ============================================================================

  async run(): Promise<TaskReport> {
    if (this.task.isTerminal()) {
      return this.createReport('failed', 'Task is already terminal');
    }

    this.startTime = Date.now();

    // Initialize task
    this.task.transition('running');
    await this.emitEvent('user_message_accepted', { task: this.task.description, taskId: this.task.id });

    // Add system message
    const systemMessage: Message = {
      id: newMessageId(),
      role: 'system',
      content: this.buildSystemPrompt(this.task),
    };
    this.task.messages.push(systemMessage);

    // Main loop
    while (true) {
      // Check limits
      const limitError = this.checkLimits();
      if (limitError) {
        if (this.cancelled) {
          this.task.transition('cancelled');
          return this.createReport('cancelled', 'Cancelled');
        }
        this.task.transition('failed');
        return this.createReport('stopped', limitError);
      }

      this.iterations++;

      // OBSERVE: Build messages from task history
      const messages = this.task.messages;

      // DECIDE: Request from provider
      this.requests++;
      await this.emitEvent('model_request_started', {
        request: this.requests,
        model: this.model,
        provider: this.provider.name,
        messagesCount: messages.length,
        toolsCount: this.registry.schemas().length,
      });

      let response: ModelResponse;
      try {
        response = await this.provider.request(this.model, messages, this.registry.schemas());
      } catch (error) {
        await this.emitEvent('model_response_received', {
          request: this.requests,
          error: error instanceof Error ? error.message : String(error),
        });
        this.task.transition('failed');
        return this.createReport('failed', `Provider error: ${error instanceof Error ? error.message : String(error)}`);
      }

      await this.emitEvent('model_response_received', {
        request: this.requests,
        toolCalls: response.toolCalls.length,
        contentLength: response.content.length,
        usage: response.usage,
      });

      this.actions.push({
        kind: 'model_request',
        target: this.provider.name,
        ok: true,
        detail: '',
      });

      // No tool calls = final answer
      if (response.toolCalls.length === 0) {
        const assistantMessage: Message = {
          id: newMessageId(),
          role: 'assistant',
          content: response.content,
        };
        this.task.messages.push(assistantMessage);
        this.task.transition('completed');
        return this.createReport('completed');
      }

      // ACT: Execute tool calls
      if (this.task.status !== 'running') {
        this.task.transition('running');
      }

      for (const toolCall of response.toolCalls) {
        this.toolCalls++;
        if (this.toolCalls > this.limits.maxToolCalls) {
          this.task.transition('failed');
          return this.createReport('stopped', 'Tool call limit exhausted');
        }

        await this.emitEvent('tool_requested', {
          tool: toolCall.name,
          toolCallId: toolCall.id,
          arguments: toolCall.arguments,
        });

        const tool = this.registry.get(toolCall.name);
        if (!tool) {
          const result: ToolResult = {
            toolCallId: toolCall.id,
            name: toolCall.name,
            error: `Unknown tool: ${toolCall.name}`,
          };
          this.task.results.push(result);
          this.task.messages.push({
            id: newMessageId(),
            role: 'tool',
            content: '',
            toolCallId: toolCall.id,
          });
          continue;
        }

        // Check permissions
        const decision = this.policy.decide(toolCall.name, toolCall.arguments);
        if (decision === 'deny') {
          await this.emitEvent('permission_required', {
            tool: toolCall.name,
            toolCallId: toolCall.id,
            arguments: toolCall.arguments,
            risk: tool.spec.risk,
          });
          this.task.transition('waiting_for_permission');
          return this.createReport('waiting_for_permission');
        }

        // Execute tool
        const startTime = Date.now();
        const context = {
          workspaceRoot: '', // TODO: get actual workspace root from config
          sessionId: '',
          abortSignal: this.abortController.signal,
        };

        const result = await tool.call(toolCall.arguments, context);
        const durationMs = Date.now() - startTime;

        // Bound output
        let output = result.output ?? '';
        if (output.length > this.limits.maxOutputBytes) {
          output = output.slice(0, this.limits.maxOutputBytes) + '\n...[output truncated]';
        }

        const finalResult: ToolResult = {
          toolCallId: toolCall.id,
          name: toolCall.name,
          output: result.error ? undefined : output,
          error: result.error,
        };

        const ok = !result.error;
        this.actions.push({
          kind: 'tool_call',
          target: toolCall.name,
          ok,
          detail: result.error ?? '',
        });

        await this.emitEvent('tool_completed', {
          tool: toolCall.name,
          toolCallId: toolCall.id,
          ok,
          error: result.error,
          outputLength: output.length,
          durationMs,
        });

        this.task.results.push(finalResult);
        this.task.messages.push({
          id: newMessageId(),
          role: 'tool',
          content: output,
          toolCallId: toolCall.id,
        });
      }

      await this.emitEvent('iteration_completed', {
        iteration: this.iterations,
        toolCallsInIteration: response.toolCalls.length,
        remainingBudget: {
          iterations: this.limits.maxIterations - this.iterations,
          requests: this.limits.maxRequests - this.requests,
          toolCalls: this.limits.maxToolCalls - this.toolCalls,
        },
      });
    }
  }

  // ============================================================================
  // Helpers
  // ============================================================================

  private checkLimits(): string | null {
    if (this.cancelled) return 'cancelled';

    const elapsed = (Date.now() - this.startTime) / 1000;
    if (elapsed >= this.limits.maxWallClockSeconds) {
      return `Wall-clock limit (${this.limits.maxWallClockSeconds}s) exhausted`;
    }
    if (this.iterations >= this.limits.maxIterations) {
      return `Iteration limit (${this.limits.maxIterations}) exhausted`;
    }
    if (this.requests >= this.limits.maxRequests) {
      return `Model request limit (${this.limits.maxRequests}) exhausted`;
    }
    if (this.toolCalls >= this.limits.maxToolCalls) {
      return `Tool call limit (${this.limits.maxToolCalls}) exhausted`;
    }
    return null;
  }

  private buildSystemPrompt(task: Task): string {
    return `You are CHAD, a local-first coding agent. Solve the user's task using the available tools, then state your final answer.
Task: ${task.description}`;
  }

  private createReport(outcome: LoopOutcome, error?: string): TaskReport {
    const elapsed = (Date.now() - this.startTime) / 1000;
    return {
      taskId: this.task.id,
      status: this.task.status,
      outcome,
      iterations: this.iterations,
      requests: this.requests,
      toolCalls: this.toolCalls,
      wallClockSeconds: elapsed,
      actions: this.actions,
      filesChanged: [],
      checksRun: [],
      unverified: ['file-change and check instrumentation pending'],
      results: this.task.results,
      error,
    };
  }

  private async emitEvent(type: RuntimeEvent['type'], payload: unknown): Promise<void> {
    await this.emit({
      type,
      timestamp: new Date(),
      payload,
    });
  }
}

// Re-export types
export type { LoopOutcome };
export { DEFAULT_LOOP_LIMITS } from '../domain/contracts.js';