/**
 * Agent Loop - bounded observe/decide/act cycle.
 */

import type {
  ActionPerformed,
  LoopLimits,
  LoopOutcome,
  Message,
  ModelName,
  Task,
  TaskReport,
  ToolCall,
  ToolCallId,
  ToolResult,
} from '../domain/contracts.js';
import {
  CancellationError,
  ProviderError,
  newMessageId,
  validateLoopLimits,
} from '../domain/contracts.js';
import type {
  EventEmitter,
  EventSink,
  RuntimeEvent,
  RuntimeEventMap,
  RuntimeEventType,
} from '../domain/events.js';
import { EventBus, createRuntimeEvent } from '../domain/events.js';
import type {
  ModelResponse,
  Provider,
  ProviderCapabilities,
  StreamChunk,
  ToolSchema,
} from '../gateway/contracts.js';
import { parseJsonObjectStrict } from '../gateway/json.js';
import { DeadlineExceededError, boundOutput, firstExhaustedBudget } from './budgets.js';
import type { ExhaustedBudget } from './budgets.js';

import { redactSecrets, redactValue } from '../security/redaction.js';
import { resolveInstructions } from './context/discovery.js';
import { contextForSet, estimateTokens } from './context/instructions.js';
import type { PermissionPolicy, SandboxPolicy } from './permissions/index.js';
import { RunLedger } from './report.js';
import type { ToolRegistry } from './tools/base.js';

// ============================================================================
// Agent Loop Types
// ============================================================================

export type PermissionResolution = 'allow' | 'deny';

/** A tool call that requires an interactive decision from the user. */
export interface PermissionRequest {
  readonly tool: string;
  readonly toolCallId: ToolCallId;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly risk: 'read' | 'write' | 'execute' | 'dangerous';
}

/** Resolves an `ask` permission decision. */
export type PermissionResolver = (request: PermissionRequest) => Promise<PermissionResolution>;

/** Tool call accumulated from streamed chunks. */
interface PendingToolCall {
  id: ToolCallId;
  name: string;
  arguments: Record<string, unknown>;
  rawArguments: string;
  /** Set when the provider reported that the call cannot be executed. */
  error?: string;
}

/**
 * Maximum number of tool output characters carried by a `tool_completed`
 * event. The full output stays in the task history; the event only carries a
 * bounded preview so clients cannot be flooded by a large command result.
 */
const MAX_EVENT_OUTPUT_CHARS = 4000;

/**
 * The longest delay a timer of Node accepts, in milliseconds.
 *
 * A longer delay overflows the clock of the timer, and it fires at once:
 * a budget of thirty days would stop the run immediately. The deadline of
 * a run is armed in intervals of at most this length.
 */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * The arguments of a call, without the secrets.
 *
 * The events are written to the session history and can be read by a
 * client: a secret that the model put in the arguments of a call — a
 * password, a token, the content of a file that holds a key — must not
 * travel with the event.
 *
 * The tool itself receives the real arguments, and so does the user who
 * approves the call: a redacted command would hide what it does.
 */
function redactArguments(
  args: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> {
  return redactValue(args) as Record<string, unknown>;
}

export interface AgentLoopOptions {
  readonly task: Task;
  readonly provider: Provider;
  readonly registry: ToolRegistry;
  readonly model: ModelName;
  readonly policy: PermissionPolicy;
  readonly sandboxPolicy: SandboxPolicy;
  readonly limits: LoopLimits;
  readonly onEvent?: EventSink;
  /** Called when the policy asks for confirmation. Without it, `ask` is denied. */
  readonly permissionResolver?: PermissionResolver;
  /** Use the provider streaming API when it is available. */
  readonly streaming?: boolean;
  /** Root directory tools are bound to. Defaults to the current directory. */
  readonly workspaceRoot?: string;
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
  /** The timer of the wall clock: it stops the run when it is exhausted. */
  private deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  /** The instant at which the wall clock of the run is exhausted. */
  private deadlineAt = 0;
  /** Set when the wall clock of the run is exhausted. */
  private deadlineReached = false;

  /** What the run did, and what it did not verify. */
  private readonly ledger: RunLedger;
  /** The answer of the model, when the run reached one. */
  private finalAnswer?: string;

  constructor(private options: AgentLoopOptions) {
    this.task = options.task;
    this.provider = options.provider;
    this.registry = options.registry;
    this.model = options.model;
    this.policy = options.policy;
    this.sandboxPolicy = options.sandboxPolicy;
    // The budgets are checked where they are given to the runtime: a
    // limit of zero, a negative limit or an infinite limit is refused
    // here, and not silently accepted.
    this.limits = validateLoopLimits(options.limits);
    this.ledger = new RunLedger(options.workspaceRoot ?? process.cwd());
    this.eventBus = new EventBus();
    this.abortController = new AbortController();

    // Forward events to external listener
    if (options.onEvent) {
      this.eventBus.on(async (event) => {
        await options.onEvent?.emit(event);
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

  getState(): {
    task: Task;
    cancelled: boolean;
    startTime: number;
    iterations: number;
    requests: number;
    toolCalls: number;
    actions: ActionPerformed[];
  } {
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
      return this.finish('failed', 'Task is already terminal');
    }

    // The elapsed time is measured with a monotonic clock: the clock of
    // the system can step backwards, and a negative duration would be
    // refused by the contract of the events.
    this.startTime = performance.now();
    this.startDeadline();

    try {
      return await this.runLoop();
    } finally {
      this.stopDeadline();
    }
  }

  /**
   * Start the deadline of the run.
   *
   * The wall clock is a maximum, and not a check between two iterations:
   * a provider that takes ten minutes, or a tool that takes ten
   * minutes, must not keep the run going past the limit. The timer
   * aborts the signal of the run, which the provider and the tools
   * watch.
   */
  private startDeadline(): void {
    this.deadlineReached = false;
    this.deadlineAt = Date.now() + this.limits.maxWallClockSeconds * 1000;
    this.armDeadline();
  }

  /**
   * Arm the timer of the deadline.
   *
   * A timer of Node accepts a delay of at most 2^31-1 milliseconds: a
   * longer delay overflows, and it fires at once. A budget of thirty
   * days would therefore stop the run immediately. The deadline is armed
   * in bounded intervals, and the duration that is left is checked each
   * time the timer fires.
   */
  private armDeadline(): void {
    // The user who cancelled the run keeps the reason of the
    // cancellation: the wall clock did not stop the run.
    if (this.cancelled) return;

    const remaining = this.deadlineAt - Date.now();
    if (remaining <= 0) {
      this.deadlineReached = true;
      this.abortController.abort();
      return;
    }

    this.deadlineTimer = setTimeout(
      () => {
        this.armDeadline();
      },
      Math.min(remaining, MAX_TIMER_DELAY_MS)
    );
  }

  /** Clear the deadline of the run. */
  private stopDeadline(): void {
    if (this.deadlineTimer) {
      clearTimeout(this.deadlineTimer);
      this.deadlineTimer = undefined;
    }
  }

  /** The message that says why the run was stopped. */
  private stopMessage(): string {
    if (this.deadlineReached) {
      return `Wall-clock limit (${this.limits.maxWallClockSeconds}s) exhausted`;
    }
    return 'Cancelled';
  }

  /**
   * The error that says why the run was stopped.
   *
   * The wall clock of the run and the cancellation of the user are two
   * different stops: the report names the one that happened.
   */
  private stopError(): Error {
    if (this.deadlineReached) {
      return new DeadlineExceededError(this.stopMessage());
    }
    return new CancellationError('Cancelled');
  }

  private async runLoop(): Promise<TaskReport> {
    // Initialize task
    this.task.transition('running');
    await this.emitEvent('user_message_accepted', {
      task: this.task.description,
      taskId: this.task.id,
    });

    // Seed the conversation. The system prompt comes first, then the user
    // turn: providers require the first non-system message to come from the
    // user. Any prior conversation supplied by the caller is kept between
    // the system prompt and the new user turn.
    const context = await this.buildContext(this.task);
    if (context.overflow) {
      // The prompt does not fit the context window of the model, even
      // without any instruction: the run would send more than the model
      // can hold. The run stops here, with the reason.
      this.task.transition('failed');
      return this.finish(
        'failed',
        `The task and the instructions of the repository do not fit the context window of the model: ${context.estimatedTokens} tokens are needed, ${context.availableTokens} are available`
      );
    }

    // The instruction files that were refused are named in the prompt
    // when there is room for them. When there is not, the count is
    // reported here, so that nothing is dropped silently.
    if (context.refusalsTotal > context.refusalsReported) {
      this.actions.push({
        kind: 'notice',
        target: 'instructions',
        ok: true,
        detail: `${context.refusalsTotal} instruction files were not applied, and could not be named in the prompt`,
      });
    }

    const systemMessage: Message = {
      id: newMessageId(),
      role: 'system',
      content: context.systemPrompt,
    };
    const userMessage: Message = {
      id: newMessageId(),
      role: 'user',
      content: this.task.description,
    };
    this.task.messages.unshift(systemMessage);
    this.task.messages.push(userMessage);

    // Main loop
    while (true) {
      // Check limits
      const limitError = this.checkLimits();
      if (limitError) {
        if (this.cancelled) {
          this.task.transition('cancelled');
          return this.finish('cancelled', 'Cancelled');
        }
        this.task.transition('failed');
        return this.finish('stopped', limitError);
      }
      this.iterations++;

      // OBSERVE: Build messages from task history
      const messages = this.task.messages;

      // DECIDE: Request from provider
      this.requests++;
      // The tools that are sent are the tools of the registry, when the
      // provider declares that it can call them.
      const capabilities = this.provider.capabilitiesFor(this.model);
      await this.emitEvent('model_request_started', {
        request: this.requests,
        model: this.model,
        provider: this.provider.name,
        messagesCount: messages.length,
        toolsCount: capabilities.toolCalling ? this.registry.schemas().length : 0,
      });

      let response: ModelResponse;
      try {
        response = await this.requestModel(messages, capabilities);
      } catch (error) {
        if (error instanceof DeadlineExceededError) {
          // The wall clock of the run is exhausted: the provider was
          // still answering. The run stops, and says why.
          this.task.transition('failed');
          return this.finish('stopped', error.message);
        }

        if (error instanceof CancellationError || this.cancelled) {
          // The task was cancelled while the provider was answering: it is
          // not a failure of the provider.
          this.task.transition('cancelled');
          return this.finish('cancelled', 'Cancelled');
        }

        const message = error instanceof Error ? error.message : String(error);
        // The kind of the failure is the same for every provider: it tells
        // a refused key from a rate limit without reading the message.
        const kind = error instanceof ProviderError ? error.kind : undefined;

        await this.emitEvent('model_response_received', {
          request: this.requests,
          toolCalls: 0,
          contentLength: 0,
          error: kind ? `${kind}: ${message}` : message,
        });
        this.task.transition('failed');
        return this.finish(
          'failed',
          kind ? `Provider error (${kind}): ${message}` : `Provider error: ${message}`
        );
      }

      await this.emitEvent('model_response_received', {
        request: this.requests,
        toolCalls: response.toolCalls.length,
        contentLength: response.content.length,
        content: response.content,
        usage: response.usage,
      });

      this.actions.push({
        kind: 'model_request',
        target: this.provider.name,
        ok: true,
        detail: '',
      });

      // The reason why the provider stopped is part of the answer. A
      // response that stopped because of an error is a failure, and a
      // response that was cut short is not a success: the run says so
      // instead of ending as if the task were done.
      if (response.stopReason === 'error' || response.stopReason === 'max_tokens') {
        const reason =
          response.stopReason === 'error'
            ? `Provider error: ${response.content || 'the provider stopped with an error'}`
            : 'The answer was cut short: the model reached the limit of tokens';

        // The turn of the assistant comes before its results: a provider
        // expects the call to precede its result.
        this.task.messages.push({
          id: newMessageId(),
          role: 'assistant',
          content: response.content,
          ...(response.toolCalls.length > 0 ? { toolCalls: response.toolCalls } : {}),
        });

        // Every announced call needs a result, otherwise the provider
        // rejects the history.
        if (response.toolCalls.length > 0) {
          await this.recordUnansweredCalls(response.toolCalls, reason);
        }

        // The user can cancel while the events are emitted: the
        // cancellation is honoured before the outcome is committed.
        if (this.cancelled) {
          this.task.transition('cancelled');
          return this.finish('cancelled', 'Cancelled');
        }

        this.task.transition('failed');
        return this.finish(response.stopReason === 'error' ? 'failed' : 'stopped', reason);
      }

      // No tool calls = final answer
      if (response.toolCalls.length === 0) {
        const assistantMessage: Message = {
          id: newMessageId(),
          role: 'assistant',
          content: response.content,
        };
        this.task.messages.push(assistantMessage);
        this.finalAnswer = response.content;

        if (this.cancelled) {
          this.task.transition('cancelled');
          return this.finish('cancelled', 'Cancelled');
        }

        this.task.transition('completed');
        return this.finish('completed');
      }

      // Keep the assistant turn (with its tool calls) in the history: providers
      // expect the tool call to precede its tool result.
      this.task.messages.push({
        id: newMessageId(),
        role: 'assistant',
        content: response.content,
        toolCalls: response.toolCalls,
      });

      // The user can cancel while the response is streaming: no tool of a
      // cancelled turn may start.
      if (this.cancelled) {
        await this.recordUnansweredCalls(response.toolCalls, 'Cancelled');
        this.task.transition('cancelled');
        return this.finish('cancelled', 'Cancelled');
      }

      // ACT: Execute tool calls
      if (this.task.status !== 'running') {
        this.task.transition('running');
      }

      for (const [callIndex, toolCall] of response.toolCalls.entries()) {
        // The cancellation can happen between two calls of the same batch.
        if (this.cancelled) {
          await this.recordUnansweredCalls(response.toolCalls.slice(callIndex), 'Cancelled');
          this.task.transition('cancelled');
          return this.finish('cancelled', 'Cancelled');
        }

        // The budget is a maximum: the call is refused before it is
        // counted, so the number of the calls that ran never exceeds the
        // limit.
        if (this.toolCalls >= this.limits.maxToolCalls) {
          // The reason follows the order of the budgets: a run that
          // reaches several budgets at once reports the one that comes
          // first, and the order never changes between two runs.
          const reason = this.exhaustedBudget()?.message ?? 'Tool call limit exhausted';

          // Every announced call needs a result, otherwise the provider
          // rejects the history: a tool call without a matching tool result
          // is an invalid request.
          await this.recordUnansweredCalls(response.toolCalls.slice(callIndex), reason);
          this.task.transition('failed');
          return this.finish('stopped', reason);
        }

        this.toolCalls++;

        await this.emitEvent('tool_requested', {
          tool: toolCall.name,
          toolCallId: toolCall.id,
          arguments: redactArguments(toolCall.arguments),
        });

        if (toolCall.error) {
          // The call cannot be executed: report the error as its result.
          const refused: ToolResult = {
            toolCallId: toolCall.id,
            name: toolCall.name,
            error: toolCall.error,
          };
          this.task.results.push(refused);
          // The call was never executed: it did not fail.
          this.ledger.noteUnanswered(toolCall.name, toolCall.error);
          this.task.messages.push({
            id: newMessageId(),
            role: 'tool',
            // The model must know that the call could not be built: an
            // empty message tells it that the tool returned nothing.
            content: `The tool failed: ${toolCall.error}`,
            toolCallId: toolCall.id,
          });
          await this.emitEvent('tool_completed', {
            tool: toolCall.name,
            toolCallId: toolCall.id,
            ok: false,
            error: toolCall.error,
            durationMs: 0,
          });
          continue;
        }

        const tool = this.registry.get(toolCall.name);
        if (!tool) {
          const reason = `Unknown tool: ${toolCall.name}`;
          const result: ToolResult = {
            toolCallId: toolCall.id,
            name: toolCall.name,
            error: reason,
          };
          this.task.results.push(result);
          // There is no such tool: the call was never executed.
          this.ledger.noteUnanswered(toolCall.name, result.error ?? 'Unknown tool');
          this.task.messages.push({
            id: newMessageId(),
            role: 'tool',
            // The model must know that the tool does not exist: an empty
            // message tells it that the tool returned nothing.
            content: `The tool failed: ${result.error}`,
            toolCallId: toolCall.id,
          });
          // The call is refused: the event says so, like every other
          // refusal, so that a client does not wait for a tool that will
          // never run.
          await this.emitEvent('tool_completed', {
            tool: toolCall.name,
            toolCallId: toolCall.id,
            ok: false,
            error: reason,
            durationMs: 0,
          });
          continue;
        }

        // Check permissions
        const decision = this.policy.decide(toolCall.name, toolCall.arguments);
        let permitted = decision === 'allow';

        if (decision === 'ask') {
          const request: PermissionRequest = {
            tool: toolCall.name,
            toolCallId: toolCall.id,
            arguments: toolCall.arguments,
            risk: tool.spec.risk,
          };

          await this.emitEvent('permission_required', {
            tool: toolCall.name,
            toolCallId: toolCall.id,
            arguments: redactArguments(toolCall.arguments),
            risk: tool.spec.risk,
            decision: 'ask',
          });

          if (!this.options.permissionResolver) {
            // No interactive surface available: fail closed.
            await this.recordUnansweredCalls(
              response.toolCalls.slice(callIndex),
              'Permission required, but no interactive resolver is available'
            );
            this.task.transition('waiting_for_permission');
            return this.finish(
              'waiting_for_permission',
              'Permission required, but no interactive resolver is available'
            );
          }

          let resolution: PermissionResolution;
          try {
            resolution = await this.options.permissionResolver(request);
          } catch (error) {
            // The resolver failed: the calls of the batch are recorded as
            // unanswered, so the history stays valid and the run ends with a
            // report instead of an exception.
            const reason = `Permission request failed: ${
              error instanceof Error ? error.message : String(error)
            }`;
            await this.recordUnansweredCalls(response.toolCalls.slice(callIndex), reason);
            this.task.transition('failed');
            return this.finish('failed', reason);
          }
          permitted = resolution === 'allow';

          if (!permitted) {
            const denied: ToolResult = {
              toolCallId: toolCall.id,
              name: toolCall.name,
              error: 'Permission denied by user',
            };
            this.task.results.push(denied);
            // The user refused the call: it never ran.
            this.ledger.noteUnanswered(toolCall.name, denied.error ?? 'Permission denied by user');
            this.task.messages.push({
              id: newMessageId(),
              role: 'tool',
              // The model must know that the call was refused: the next
              // turn can ask again, or answer without the tool.
              content: 'The tool failed: Permission denied by user',
              toolCallId: toolCall.id,
            });
            await this.emitEvent('tool_completed', {
              tool: toolCall.name,
              toolCallId: toolCall.id,
              ok: false,
              error: 'Permission denied by user',
              durationMs: 0,
            });
            continue;
          }
        }

        if (decision === 'deny') {
          await this.emitEvent('permission_required', {
            tool: toolCall.name,
            toolCallId: toolCall.id,
            arguments: redactArguments(toolCall.arguments),
            risk: tool.spec.risk,
            decision: 'deny',
          });
          // The call is refused: record a result so the history stays valid.
          await this.recordUnansweredCalls(
            response.toolCalls.slice(callIndex),
            'Permission denied by policy'
          );
          this.task.transition('waiting_for_permission');
          return this.finish('waiting_for_permission', 'Permission denied by policy');
        }

        // Execute tool
        // The duration is measured with a monotonic clock, and rounded to
        // a whole millisecond: the clock of the system can step
        // backwards, and a negative duration would be refused by the
        // contract of the events.
        const startTime = performance.now();
        const context = {
          workspaceRoot: this.options.workspaceRoot ?? process.cwd(),
          sessionId: this.task.id,
          abortSignal: this.abortController.signal,
          toolCallId: toolCall.id,
        };

        // The wall clock of the run is a deadline: a tool that never
        // returns does not keep the run past its limit. The tool
        // receives the signal of the run, so a tool that watches it
        // stops on its own.
        //
        // The tool is started only after the signal of the run was
        // checked: a call that crosses the deadline while it waits for
        // its permission must not run with an already aborted signal.
        let result: ToolResult;
        try {
          result = await this.untilDeadline(() => tool.call(toolCall.arguments, context));
        } catch (error) {
          if (error instanceof DeadlineExceededError) {
            // The call is recorded, so that the history stays valid, and
            // the run stops: the wall clock is exhausted.
            await this.recordUnansweredCalls(response.toolCalls.slice(callIndex), error.message);
            this.task.transition('failed');
            return this.finish('stopped', error.message);
          }

          if (error instanceof CancellationError || this.cancelled) {
            // The user cancelled the run while the tool was running: the
            // call is recorded, so that the history stays valid, and the
            // run ends as a cancellation — and not as a failure.
            await this.recordUnansweredCalls(response.toolCalls.slice(callIndex), 'Cancelled');
            this.task.transition('cancelled');
            return this.finish('cancelled', 'Cancelled');
          }

          throw error;
        }

        const durationMs = Math.round(performance.now() - startTime);

        // The ledger knows what the tool did: the file it changed, the
        // command it ran, and whether it failed.
        this.ledger.noteResult(toolCall.name, result, toolCall.arguments);

        // Bound output: the limit counts the bytes, and the text that
        // marks the truncation is part of the output that is kept.
        // The output and the error are redacted before they reach the
        // model, the events and the history: a command that prints its
        // environment, or a file that holds a key, must not send the
        // secret to the provider.
        const output = redactSecrets(
          boundOutput(result.output ?? '', this.limits.maxOutputBytes)
        );
        const error = result.error
          ? redactSecrets(boundOutput(result.error, this.limits.maxOutputBytes))
          : undefined;

        const finalResult: ToolResult = {
          toolCallId: toolCall.id,
          name: toolCall.name,
          output: result.error ? undefined : output,
          error,
          exitCode: result.exitCode,
          outputLength: result.outputLength,
          truncated: result.truncated,
        };

        const ok = !result.error;
        this.actions.push({
          kind: 'tool_call',
          target: toolCall.name,
          ok,
          detail: error ?? '',
        });

        await this.emitEvent('tool_completed', {
          tool: toolCall.name,
          toolCallId: toolCall.id,
          ok,
          error,
          output:
            output.length > MAX_EVENT_OUTPUT_CHARS
              ? output.slice(0, MAX_EVENT_OUTPUT_CHARS)
              : output,
          outputLength: result.outputLength ?? output.length,
          // The change is carried by the event so the interface can show
          // the changed lines. It never reaches the conversation: only the
          // output of the tool is sent to the model.
          diff: result.diff,
          durationMs,
        });

        this.task.results.push(finalResult);
        this.task.messages.push({
          id: newMessageId(),
          role: 'tool',
          // The model must see the failure of the tool: an empty message
          // tells it that the tool returned nothing, and not that it
          // failed. The failure is what the next turn is built on.
          content: result.error
            ? `The tool failed: ${error}${output ? `\n${output}` : ''}`
            : output,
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

  /**
   * Request the model, using the provider streaming API when enabled and
   * available. Streamed content is forwarded as `model_stream_chunk` events
   * so clients (TUI, CLI) can render tokens as they arrive.
   *
   * The capabilities of the provider are read before the request: a
   * provider that does not declare that it can call tools receives no tool
   * schema, and a provider that does not declare that it can stream is
   * asked for a completed response. The runtime never assumes a capability
   * that the provider did not announce.
   */
  private async requestModel(
    messages: readonly Message[],
    capabilities: ProviderCapabilities
  ): Promise<ModelResponse> {
    const tools = capabilities.toolCalling ? this.registry.schemas() : [];
    const streamRequest = capabilities.streaming ? this.provider.streamRequest : undefined;

    if (!this.options.streaming || typeof streamRequest !== 'function') {
      return this.requestCompleted(messages, tools);
    }

    let content = '';
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    // The reason why the provider stopped the stream: a stream that was
    // cut by the limit of the tokens is not a finished answer.
    let stopReason: ModelResponse['stopReason'] | undefined;
    const pending = new Map<string, PendingToolCall>();

    // The provider stream is consumed through an explicit iterator so a
    // stalled provider can be abandoned when the task is cancelled.
    const iterator = streamRequest
      .call(this.provider, this.model, messages, tools)
      [Symbol.asyncIterator]();

    while (true) {
      const next = await this.nextChunk(iterator);
      if (!next) {
        break;
      }
      const chunk = next;

      switch (chunk.type) {
        case 'content':
          content += chunk.text;
          await this.emitEvent('model_stream_chunk', { text: chunk.text });
          break;
        case 'tool_call': {
          const existing = pending.get(chunk.toolCall.id);
          pending.set(chunk.toolCall.id, {
            id: chunk.toolCall.id,
            name: chunk.toolCall.name || existing?.name || '',
            arguments: { ...existing?.arguments, ...chunk.toolCall.arguments },
            rawArguments: existing?.rawArguments ?? '',
            // The provider can report that the call cannot be executed, for
            // example when its arguments are not valid JSON. The error is
            // kept: the call must not run with empty arguments.
            error: chunk.toolCall.error ?? existing?.error,
          });
          break;
        }
        case 'tool_call_delta': {
          const key = chunk.toolCallId || 'pending';
          const existing = pending.get(key) ?? {
            id: chunk.toolCallId,
            name: '',
            arguments: {},
            rawArguments: '',
          };
          existing.name = chunk.partial.name ?? existing.name;
          if (chunk.partial.arguments) {
            existing.arguments = { ...existing.arguments, ...chunk.partial.arguments };
          }
          if (chunk.argumentsDelta) {
            existing.rawArguments += chunk.argumentsDelta;
          }
          pending.set(key, existing);
          break;
        }
        case 'usage':
          usage = chunk.usage;
          break;
        case 'stop_reason':
          stopReason = chunk.stopReason;
          break;
        case 'error':
          throw chunk.error;
      }
    }

    const toolCalls = Array.from(pending.values()).map((call) => {
      if (call.error) {
        // The provider reported that the call cannot be executed: it is
        // refused instead of being run with empty arguments.
        return {
          id: call.id,
          name: call.name,
          arguments: {},
          error: call.error,
        };
      }

      if (!call.rawArguments) {
        return { id: call.id, name: call.name, arguments: call.arguments };
      }

      const parsed = parseJsonObjectStrict(call.rawArguments);
      if (!parsed) {
        // The streamed arguments are not valid JSON: the call is refused
        // instead of being executed with empty arguments.
        return {
          id: call.id,
          name: call.name,
          arguments: {},
          error: `Invalid tool arguments for '${call.name}': the streamed arguments are not valid JSON`,
        };
      }

      return {
        id: call.id,
        name: call.name,
        arguments:
          Object.keys(parsed).length > 0 ? { ...call.arguments, ...parsed } : call.arguments,
      };
    });

    return {
      content,
      toolCalls,
      usage,
      // The reason the provider gave is kept: a stream that was cut by
      // the limit of the tokens is not a finished answer. When the
      // provider did not say why it stopped, the calls of the answer
      // tell.
      stopReason: stopReason ?? (toolCalls.length > 0 ? 'tool_use' : 'end_turn'),
      model: this.model,
    };
  }

  /**
   * Ask the provider for a completed response.
   *
   * The request is raced against the signal of the run: a provider that
   * never answers must not keep the task running. The failure of the
   * provider is reported, never swallowed.
   */
  private async requestCompleted(
    messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): Promise<ModelResponse> {
    if (this.cancelled) {
      throw new CancellationError('Cancelled');
    }

    let onAbort: (() => void) | undefined;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(this.stopError());
      if (this.abortController.signal.aborted) {
        onAbort();
        return;
      }
      this.abortController.signal.addEventListener('abort', onAbort, { once: true });
    });

    // The rejection is handled here, so a request that fails after the
    // task was cancelled does not become an unhandled rejection.
    const requestPromise = this.provider.request(this.model, messages, tools).then(
      (response) => ({ response }),
      (error: unknown) => ({ error })
    );

    try {
      const outcome = await Promise.race([requestPromise, abortPromise]);
      if ('error' in outcome) {
        throw outcome.error;
      }
      return outcome.response;
    } finally {
      if (onAbort) {
        this.abortController.signal.removeEventListener('abort', onAbort);
      }
    }
  }

  /**
   * Read the next chunk of the provider stream.
   *
   * The read is raced against the signal of the run: a provider that sends
   * its headers and then stalls must not keep the task running. An error of
   * the provider is reported, never swallowed.
   */
  private async nextChunk(iterator: AsyncIterator<StreamChunk>): Promise<StreamChunk | undefined> {
    if (this.cancelled) {
      return undefined;
    }

    let onAbort: (() => void) | undefined;
    const abortPromise = new Promise<undefined>((resolve, reject) => {
      onAbort = () => {
        // The wall clock of the run is a deadline: the stream is not
        // simply abandoned, the run stops and says why.
        if (this.deadlineReached) {
          reject(new DeadlineExceededError(this.stopMessage()));
          return;
        }
        resolve(undefined);
      };
      if (this.abortController.signal.aborted) {
        onAbort();
        return;
      }
      this.abortController.signal.addEventListener('abort', onAbort, { once: true });
    });

    // The rejection is handled here, so a stream that fails after the task
    // was cancelled does not become an unhandled rejection.
    const nextPromise = iterator.next().then(
      (result) => ({ result }),
      (error: unknown) => ({ error })
    );

    try {
      const outcome = await Promise.race([nextPromise, abortPromise]);
      if (!outcome) {
        return undefined;
      }
      if ('error' in outcome) {
        throw outcome.error;
      }
      if (outcome.result.done) {
        return undefined;
      }
      return outcome.result.value;
    } finally {
      if (onAbort) {
        this.abortController.signal.removeEventListener('abort', onAbort);
      }
    }
  }

  /**
   * Wait for a piece of work, unless the run is stopped.
   *
   * The wall clock of the run is a deadline: the work is abandoned when
   * the deadline is reached, and the run says that the wall clock was
   * exhausted. The user who cancels the run gets the same treatment,
   * with the reason of the cancellation.
   *
   * The work is given as a factory, and not as a promise: the signal of
   * the run is checked before the work starts, so that a tool is never
   * started with an already aborted signal. The race between the work
   * and the deadline stays the same once the work has started.
   */
  private async untilDeadline<T>(work: () => Promise<T>): Promise<T> {
    if (this.cancelled) {
      throw new CancellationError('Cancelled');
    }

    // The signal of the run may already be aborted: the deadline was
    // reached while the tool waited for its permission. The work must
    // not start: a tool that starts with an aborted signal does not watch
    // it, and it can write its file while the run says that it stopped.
    if (this.abortController.signal.aborted) {
      throw this.stopError();
    }

    let onAbort: (() => void) | undefined;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(this.stopError());
      if (this.abortController.signal.aborted) {
        onAbort();
        return;
      }
      this.abortController.signal.addEventListener('abort', onAbort, { once: true });
    });

    // The work starts here: the signal of the run was checked, and the
    // listener of the abort is already armed.
    //
    // The rejection is handled here, so a tool that fails after the run
    // was stopped does not become an unhandled rejection.
    const workPromise = work().then(
      (value) => ({ value }),
      (error: unknown) => ({ error })
    );

    try {
      const outcome = await Promise.race([workPromise, abortPromise]);
      if ('error' in outcome) {
        throw outcome.error;
      }
      return outcome.value;
    } finally {
      if (onAbort) {
        this.abortController.signal.removeEventListener('abort', onAbort);
      }
    }
  }

  /**
   * The first budget that the run has exhausted.
   *
   * The order is the one of `BUDGET_ORDER`: the wall clock comes first,
   * because it bounds everything else; then the iterations, then the
   * requests, then the calls of tool. A run that reaches several budgets
   * at once reports the one that comes first in this order.
   */
  private checkLimits(): string | null {
    if (this.cancelled) return 'cancelled';

    return this.exhaustedBudget()?.message ?? null;
  }

  /**
   * The first budget that the run has exhausted.
   *
   * The usage of the run is read here, so that every place that reports
   * an exhausted budget names the same one: the order of the budgets
   * does not depend on where the run noticed.
   */
  private exhaustedBudget(): ExhaustedBudget | null {
    return firstExhaustedBudget(
      {
        wallClockSeconds: (performance.now() - this.startTime) / 1000,
        iterations: this.iterations,
        requests: this.requests,
        toolCalls: this.toolCalls,
      },
      this.limits
    );
  }

  /**
   * Build the context of the run: the prompt of the system, and the size
   * of that prompt.
   *
   * The instructions of the repository are discovered in the workspace of
   * the run, and they are inserted as project data: the policy of CHAD
   * comes first, and the instructions cannot change it.
   *
   * The label of the workspace names the root the tools are bound to, and
   * not the root the instructions were discovered from: a repository holds
   * several workspaces, and a path that the model builds from the label
   * must resolve against the root of the tools.
   *
   * The budget of the instructions is what is left of the context window
   * once the conversation, the turn of the user and the tools are taken
   * out of it. The instructions are optional: the conversation is not.
   */
  private async buildContext(task: Task): Promise<{
    readonly systemPrompt: string;
    readonly estimatedTokens: number;
    readonly availableTokens: number;
    readonly overflow: boolean;
    readonly refusalsReported: number;
    readonly refusalsTotal: number;
  }> {
    const workspaceRoot = this.options.workspaceRoot ?? process.cwd();
    const set = await resolveInstructions(workspaceRoot);
    const capabilities = this.provider.capabilitiesFor(this.model);
    const reserved = Math.floor(capabilities.contextWindow / 4);

    // The conversation that is kept, the turn of the user and the tools
    // are part of the request: they are taken out of the budget before
    // the instructions are chosen.
    const history = task.messages.reduce(
      (total, message) => total + estimateTokens(message.content),
      0
    );
    const user = estimateTokens(task.description);
    const tools = estimateTokens(JSON.stringify(this.registry.schemas()));

    const availableTokens = Math.max(
      0,
      capabilities.contextWindow - reserved - history - user - tools
    );

    const context = contextForSet(
      set,
      task.description,
      {
        maxTokens: capabilities.contextWindow,
        reservedTokens: reserved,
        availableTokens,
      },
      workspaceRoot
    );

    return {
      systemPrompt: context.systemPrompt,
      estimatedTokens: context.estimatedTokens,
      availableTokens,
      overflow: context.overflow,
      refusalsReported: context.refusalsReported,
      refusalsTotal: context.refusalsTotal,
    };
  }

  /**
   * Record a result for calls that were announced but never executed.
   *
   * Providers require every tool call to be followed by a matching result.
   * When a batch stops early — a limit, a refusal or a missing resolver —
   * the remaining calls are recorded as refused so the history stays valid.
   */
  private async recordUnansweredCalls(calls: readonly ToolCall[], reason: string): Promise<void> {
    for (const call of calls) {
      const refused: ToolResult = {
        toolCallId: call.id,
        name: call.name,
        error: reason,
      };
      this.task.results.push(refused);
      // The call was announced and did not run: the report says so.
      this.ledger.noteUnanswered(call.name, reason);
      this.task.messages.push({
        id: newMessageId(),
        role: 'tool',
        content: reason,
        toolCallId: call.id,
      });
      await this.emitEvent('tool_completed', {
        tool: call.name,
        toolCallId: call.id,
        ok: false,
        error: reason,
        durationMs: 0,
      });
    }
  }

  /**
   * End the run and publish the terminal event.
   *
   * Every run ends with exactly one terminal event, so a client can rely on
   * it instead of inspecting the returned report.
   */
  private async finish(outcome: LoopOutcome, error?: string): Promise<TaskReport> {
    const report = this.createReport(outcome, error);

    switch (outcome) {
      case 'completed':
        await this.emitEvent('task_finished', { report });
        break;
      case 'cancelled':
        await this.emitEvent('task_cancelled', {
          taskId: this.task.id,
          reason: error ?? 'Cancelled',
        });
        break;
      default:
        await this.emitEvent('task_failed', {
          taskId: this.task.id,
          error: error ?? outcome,
          status: this.task.status,
        });
        break;
    }

    return report;
  }

  /**
   * Build the report of the run.
   *
   * The report says what happened, and nothing else: the files that the
   * tools changed, the checks that ran, and the things that were not
   * verified. A field is empty when nothing fills it.
   */
  private createReport(outcome: LoopOutcome, error?: string): TaskReport {
    const elapsed = (performance.now() - this.startTime) / 1000;
    const workspaceRoot = this.options.workspaceRoot ?? process.cwd();
    return {
      taskId: this.task.id,
      status: this.task.status,
      outcome,
      iterations: this.iterations,
      requests: this.requests,
      toolCalls: this.toolCalls,
      wallClockSeconds: elapsed,
      actions: this.actions,
      filesChanged: this.ledger.filesChanged(workspaceRoot),
      checksRun: this.ledger.checksRun(),
      unverified: this.ledger.unverified(workspaceRoot, this.finalAnswer),
      results: this.task.results,
      error,
    };
  }

  private async emitEvent<T extends RuntimeEventType>(
    type: T,
    payload: RuntimeEventMap[T]
  ): Promise<void> {
    // The payload is checked against the schema of the event: an event
    // of the wrong shape is refused here, and not in the client that
    // receives it.
    await this.emit(createRuntimeEvent(type, payload));
  }
}

// Re-export types
export type { LoopOutcome };
export { DEFAULT_LOOP_LIMITS } from '../domain/contracts.js';
