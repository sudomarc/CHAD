/**
 * The budgets of a run are maxima.
 *
 * The wall clock is a deadline: a provider that never answers, or a tool
 * that never returns, does not keep the run past its limit. The number
 * of the calls of tool never exceeds its limit. The output that is kept
 * never exceeds its limit, in bytes. A limit that is zero, negative or
 * infinite is refused.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Task } from '../src/domain/contracts.js';
import type { LoopLimits, Message, ToolCallId, ToolResult } from '../src/domain/contracts.js';
import type { ModelResponse, Provider, ToolSchema } from '../src/gateway/contracts.js';
import { AgentLoop } from '../src/runtime/loop.js';
import { ConfiguredPermissionPolicy } from '../src/runtime/permissions/policy.js';
import { DEFAULT_SANDBOX_POLICY } from '../src/runtime/permissions/sandbox.js';
import { BaseTool, ToolRegistry } from '../src/runtime/tools/base.js';
import type { ToolContext } from '../src/runtime/tools/base.js';

// ============================================================================
// Test doubles
// ============================================================================

/** A provider that never answers. */
class StalledProvider implements Provider {
  readonly name = 'stalled';

  capabilitiesFor() {
    return {
      model: 'stalled-model',
      provider: this.name,
      streaming: false,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 8192,
    };
  }

  async request(): Promise<ModelResponse> {
    // The provider never answers: only the deadline of the run can stop
    // this request.
    return new Promise<ModelResponse>(() => {});
  }
}

/** A provider that replays a scripted list of responses. */
class ScriptedProvider implements Provider {
  readonly name = 'scripted';

  constructor(private readonly script: ModelResponse[]) {}

  capabilitiesFor() {
    return {
      model: 'scripted-model',
      provider: this.name,
      streaming: false,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 8192,
    };
  }

  async request(_model: string, _messages: readonly Message[], _tools: readonly ToolSchema[]) {
    const next = this.script.shift();
    if (!next) throw new Error('ScriptedProvider ran out of responses');
    return next;
  }
}

/** A tool that never returns. */
class StalledTool extends BaseTool {
  constructor() {
    super({
      name: 'stalled',
      description: 'A tool that never returns',
      inputSchema: z.object({}),
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 5,
    });
  }

  protected async execute(_args: unknown, _context: ToolContext): Promise<ToolResult> {
    return new Promise<ToolResult>(() => {});
  }
}

/** A tool that returns a given output, and counts its calls. */
class OutputTool extends BaseTool {
  calls = 0;

  constructor(private readonly output: string) {
    super({
      name: 'output',
      description: 'A tool that returns an output',
      inputSchema: z.object({}),
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 5,
    });
  }

  protected async execute(_args: unknown, _context: ToolContext): Promise<ToolResult> {
    this.calls++;
    return { toolCallId: '' as ToolCallId, name: this.spec.name, output: this.output };
  }
}

/** A tool that takes a little time, and then returns. */
class SlowTool extends BaseTool {
  calls = 0;

  constructor() {
    super({
      name: 'slow',
      description: 'A tool that takes a little time',
      inputSchema: z.object({}),
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 5,
    });
  }

  protected async execute(_args: unknown, _context: ToolContext): Promise<ToolResult> {
    this.calls++;
    await new Promise((resolve) => setTimeout(resolve, 200));
    return { toolCallId: '' as ToolCallId, name: this.spec.name, output: 'done' };
  }
}

/** A response of a provider. */
function response(content: string, toolCalls: ModelResponse['toolCalls'] = []): ModelResponse {
  return {
    content,
    toolCalls,
    stopReason: toolCalls.length > 0 ? 'tool_use' : 'end_turn',
    model: 'scripted-model',
  };
}

/** A call of a tool. */
function call(name: string, args: Record<string, unknown>, id = 'call-1') {
  return { id: id as ToolCallId, name, arguments: args };
}

/** The limits of a test, with the given overrides. */
function limits(overrides: Partial<LoopLimits> = {}): LoopLimits {
  return {
    maxIterations: 5,
    maxRequests: 10,
    maxToolCalls: 10,
    maxWallClockSeconds: 30,
    maxOutputBytes: 10_000,
    ...overrides,
  };
}

let workspace = '';

beforeEach(async () => {
  // The workspace is an empty directory: the discovery of the
  // instructions must not spend the budget of the test.
  workspace = await mkdtemp(join(tmpdir(), 'chad-budget-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

/** Run a loop with a provider and a registry. */
async function run(
  provider: Provider,
  registry: ToolRegistry,
  overrides: Partial<LoopLimits> = {}
) {
  const task = new Task('task-budget', 'do the thing');

  const loop = new AgentLoop({
    task,
    provider,
    registry,
    model: 'scripted-model',
    policy: new ConfiguredPermissionPolicy([{ tool: '*', decision: 'allow' }]),
    sandboxPolicy: DEFAULT_SANDBOX_POLICY,
    limits: limits(overrides),
    workspaceRoot: workspace,
  });

  const report = await loop.run();
  return { report, task };
}

// ============================================================================
// The tests
// ============================================================================

describe('the wall clock of a run', () => {
  it('stops the run when the deadline is reached while the provider waits', async () => {
    // The provider never answers: the deadline of the run is the only
    // thing that can stop it.
    const { report } = await run(new StalledProvider(), new ToolRegistry(), {
      maxWallClockSeconds: 0.05,
    });

    expect(report.outcome).toBe('stopped');
    expect(report.error).toMatch(/Wall-clock limit \(0.05s\) exhausted/);
  }, 5_000);

  it('stops the run when the deadline is reached while a tool is pending', async () => {
    const registry = new ToolRegistry();
    registry.register(new StalledTool());

    const provider = new ScriptedProvider([
      response('I will call a tool that never returns.', [call('stalled', {})]),
    ]);

    const { report, task } = await run(provider, registry, { maxWallClockSeconds: 0.05 });

    expect(report.outcome).toBe('stopped');
    expect(report.error).toMatch(/Wall-clock limit \(0.05s\) exhausted/);
    // The call is recorded, so that the history stays valid.
    const toolMessage = task.messages.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toMatch(/Wall-clock limit/);
  }, 5_000);

  it('reports the cancellation of the user, and not the wall clock', async () => {
    const task = new Task('task-cancelled', 'do the thing');
    const loop = new AgentLoop({
      task,
      provider: new StalledProvider(),
      registry: new ToolRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: '*', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits: limits({ maxWallClockSeconds: 30 }),
      workspaceRoot: workspace,
    });

    const running = loop.run();
    // The user cancels the run: the wall clock did not stop it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    loop.cancel();

    const report = await running;

    expect(report.outcome).toBe('cancelled');
    expect(report.error).not.toMatch(/Wall-clock/);
  });

  it('does not stop the run at once when the budget is longer than a timer accepts', async () => {
    // A timer of Node accepts a delay of at most 2^31-1 milliseconds: a
    // budget of thirty days overflowed it, and it fired at once.
    const provider = new ScriptedProvider([response('It is done.')]);

    const { report } = await run(provider, new ToolRegistry(), {
      maxWallClockSeconds: 2_592_000,
    });

    expect(report.outcome).toBe('completed');
  });

  it('keeps the timer of the deadline referenced while the run is pending', async () => {
    // The timer can be the only handle of the process: a provider that
    // waits without a socket must not let the process exit before the
    // deadline produces its report.
    const task = new Task('task-timer', 'do the thing');
    const loop = new AgentLoop({
      task,
      provider: new StalledProvider(),
      registry: new ToolRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: '*', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits: limits({ maxWallClockSeconds: 30 }),
      workspaceRoot: workspace,
    });

    const running = loop.run();
    await new Promise((resolve) => setTimeout(resolve, 20));

    const timer = (loop as unknown as { deadlineTimer?: { hasRef?: () => boolean } }).deadlineTimer;
    expect(timer?.hasRef?.()).toBe(true);

    loop.cancel();
    await running;
  });

  it('returns a cancelled report when the cancellation interrupts a tool', async () => {
    const registry = new ToolRegistry();
    registry.register(new SlowTool());

    const provider = new ScriptedProvider([response('I will call the tool.', [call('slow', {})])]);

    const task = new Task('task-cancel-tool', 'do the thing');
    const loop = new AgentLoop({
      task,
      provider,
      registry,
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: '*', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits: limits(),
      workspaceRoot: workspace,
    });

    const running = loop.run();
    // The user cancels the run while the tool is running.
    await new Promise((resolve) => setTimeout(resolve, 20));
    loop.cancel();

    // The run ends with a report, and not with a failure of the loop.
    const report = await running;

    expect(report.outcome).toBe('cancelled');
    expect(report.error).toMatch(/Cancelled/);
    // The call is recorded, so that the history stays valid.
    expect(report.results.some((result) => result.error === 'Cancelled')).toBe(true);
  });

  it('does not start a tool when the run was stopped while it waited for its permission', async () => {
    const registry = new ToolRegistry();
    const tool = new OutputTool('done');
    registry.register(tool);

    const provider = new ScriptedProvider([
      response('I will call the tool.', [call('output', {})]),
    ]);

    const task = new Task('task-permission', 'do the thing');
    // The loop cancels itself while it waits for the permission of the
    // tool: the holder keeps the reference that the resolver needs.
    const holder: { loop?: AgentLoop } = {};
    holder.loop = new AgentLoop({
      task,
      provider,
      registry,
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: '*', decision: 'ask' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits: limits(),
      workspaceRoot: workspace,
      permissionResolver: async () => {
        // The user cancels the run while the tool waits for its
        // permission: the tool must not start.
        holder.loop?.cancel();
        return 'allow';
      },
    });

    const report = await holder.loop?.run();

    expect(tool.calls).toBe(0);
    expect(report.outcome).toBe('cancelled');
  });

  it('does not start a tool when the deadline is reached while it waits for its permission', async () => {
    const registry = new ToolRegistry();
    const tool = new OutputTool('done');
    registry.register(tool);

    const provider = new ScriptedProvider([
      response('I will call the tool.', [call('output', {})]),
    ]);

    const task = new Task('task-deadline-permission', 'do the thing');
    const loop = new AgentLoop({
      task,
      provider,
      registry,
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: '*', decision: 'ask' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits: limits({ maxWallClockSeconds: 0.05 }),
      workspaceRoot: workspace,
      permissionResolver: async () => {
        // The user takes too long to answer: the deadline of the run is
        // reached while the tool waits for its permission, and the tool
        // must not start.
        await new Promise((resolve) => setTimeout(resolve, 200));
        return 'allow';
      },
    });

    const report = await loop.run();

    expect(tool.calls).toBe(0);
    expect(report.outcome).toBe('stopped');
    expect(report.error).toMatch(/Wall-clock limit/);
  }, 5_000);
});

describe('the calls of tool of a run', () => {
  it('never exceeds the limit of the calls of tool', async () => {
    const registry = new ToolRegistry();
    const tool = new OutputTool('done');
    registry.register(tool);

    // The model announces three calls, and the budget allows two.
    const provider = new ScriptedProvider([
      response('I will call the tool three times.', [
        call('output', {}, 'call-1'),
        call('output', {}, 'call-2'),
        call('output', {}, 'call-3'),
      ]),
    ]);

    const { report } = await run(provider, registry, { maxToolCalls: 2 });

    // Two calls ran: the third was refused before it was counted.
    expect(tool.calls).toBe(2);
    expect(report.toolCalls).toBe(2);
    expect(report.outcome).toBe('stopped');
    expect(report.error).toMatch(/Tool call limit \(2\) exhausted/);
    // The refused call is recorded, so that the history stays valid.
    expect(report.results).toHaveLength(3);
    expect(report.results[2]?.error).toMatch(/Tool call limit \(2\) exhausted/);
  });
});

describe('the output of a tool of a run', () => {
  it('never exceeds the limit of the output, in bytes', async () => {
    const registry = new ToolRegistry();
    // A character of four bytes is worth four bytes: the limit counts
    // the bytes, and not the characters.
    const tool = new OutputTool('🌍'.repeat(100));
    registry.register(tool);

    const provider = new ScriptedProvider([
      response('I will call the tool.', [call('output', {})]),
      response('It is done.'),
    ]);

    const { report } = await run(provider, registry, { maxOutputBytes: 100 });

    const output = report.results[0]?.output ?? '';
    expect(Buffer.byteLength(output, 'utf8')).toBeLessThanOrEqual(100);
    // The output was cut: the report says so.
    expect(output).toContain('[output truncated]');
  });

  it('keeps an output that fits the limit untouched', async () => {
    const registry = new ToolRegistry();
    registry.register(new OutputTool('short output'));

    const provider = new ScriptedProvider([
      response('I will call the tool.', [call('output', {})]),
      response('It is done.'),
    ]);

    const { report } = await run(provider, registry, { maxOutputBytes: 100 });

    expect(report.results[0]?.output).toBe('short output');
  });

  it('keeps the limit when the limit is too small for the mark of the truncation', async () => {
    const registry = new ToolRegistry();
    registry.register(new OutputTool('a long output'));

    const provider = new ScriptedProvider([
      response('I will call the tool.', [call('output', {})]),
      response('It is done.'),
    ]);

    const { report } = await run(provider, registry, { maxOutputBytes: 4 });

    const output = report.results[0]?.output ?? '';
    // The limit is the limit: the mark of the truncation does not fit,
    // and the output is cut without it.
    expect(Buffer.byteLength(output, 'utf8')).toBeLessThanOrEqual(4);
  });
});

describe('the limits of a run', () => {
  it('refuses a limit that is zero, negative or infinite', () => {
    const invalid: unknown[] = [0, -1, Number.POSITIVE_INFINITY, Number.NaN];

    for (const value of invalid) {
      expect(
        () =>
          new AgentLoop({
            task: new Task('task-limits', 'do the thing'),
            provider: new ScriptedProvider([]),
            registry: new ToolRegistry(),
            model: 'scripted-model',
            policy: new ConfiguredPermissionPolicy([{ tool: '*', decision: 'allow' }]),
            sandboxPolicy: DEFAULT_SANDBOX_POLICY,
            limits: limits({ maxToolCalls: value as number }),
            workspaceRoot: workspace,
          })
      ).toThrow(/Invalid limit 'maxToolCalls'/);
    }
  });

  it('refuses a wall clock that is zero, negative or infinite', () => {
    for (const value of [0, -1, Number.POSITIVE_INFINITY, Number.NaN]) {
      expect(
        () =>
          new AgentLoop({
            task: new Task('task-limits', 'do the thing'),
            provider: new ScriptedProvider([]),
            registry: new ToolRegistry(),
            model: 'scripted-model',
            policy: new ConfiguredPermissionPolicy([{ tool: '*', decision: 'allow' }]),
            sandboxPolicy: DEFAULT_SANDBOX_POLICY,
            limits: limits({ maxWallClockSeconds: value }),
            workspaceRoot: workspace,
          })
      ).toThrow(/Invalid limit 'maxWallClockSeconds'/);
    }
  });

  it('refuses a count that is not a whole number', () => {
    expect(
      () =>
        new AgentLoop({
          task: new Task('task-limits', 'do the thing'),
          provider: new ScriptedProvider([]),
          registry: new ToolRegistry(),
          model: 'scripted-model',
          policy: new ConfiguredPermissionPolicy([{ tool: '*', decision: 'allow' }]),
          sandboxPolicy: DEFAULT_SANDBOX_POLICY,
          limits: limits({ maxIterations: 1.5 }),
          workspaceRoot: workspace,
        })
    ).toThrow(/Invalid limit 'maxIterations'/);
  });
});

describe('the order of the budgets', () => {
  it('reports the iterations when several budgets are exhausted at once', async () => {
    // The iteration, the request and the call of tool are all exhausted
    // at the same time: the run reports the one that comes first in the
    // order of the budgets.
    const registry = new ToolRegistry();
    registry.register(new OutputTool('done'));

    const provider = new ScriptedProvider([
      response('I will call the tool.', [call('output', {})]),
    ]);

    const { report } = await run(provider, registry, {
      maxIterations: 1,
      maxRequests: 1,
      maxToolCalls: 1,
    });

    expect(report.outcome).toBe('stopped');
    expect(report.error).toMatch(/Iteration limit \(1\) exhausted/);
  });

  it('reports the iterations when a refused call exhausts several budgets at once', async () => {
    // The second call of the batch finds every budget exhausted: the run
    // reports the one that comes first in the order, and not the one of
    // the budget that refused the call.
    const registry = new ToolRegistry();
    const tool = new OutputTool('done');
    registry.register(tool);

    const provider = new ScriptedProvider([
      response('I will call the tool twice.', [
        call('output', {}, 'call-1'),
        call('output', {}, 'call-2'),
      ]),
    ]);

    const { report } = await run(provider, registry, {
      maxIterations: 1,
      maxRequests: 1,
      maxToolCalls: 1,
    });

    // The first call ran: the budget of the calls of tool allowed it.
    expect(tool.calls).toBe(1);
    expect(report.outcome).toBe('stopped');
    expect(report.error).toMatch(/Iteration limit \(1\) exhausted/);
  });

  it('names the budget that is exhausted, in the order of the budgets', async () => {
    const { firstExhaustedBudget } = await import('../src/runtime/budgets.js');

    const exhausted = firstExhaustedBudget(
      {
        wallClockSeconds: 10,
        iterations: 10,
        requests: 10,
        toolCalls: 10,
      },
      {
        maxIterations: 5,
        maxRequests: 5,
        maxToolCalls: 5,
        maxWallClockSeconds: 5,
      }
    );

    expect(exhausted?.name).toBe('wall-clock');
  });

  it('reports the iterations before the requests and the calls of tool', async () => {
    const { firstExhaustedBudget } = await import('../src/runtime/budgets.js');

    const exhausted = firstExhaustedBudget(
      {
        wallClockSeconds: 0,
        iterations: 5,
        requests: 5,
        toolCalls: 5,
      },
      {
        maxIterations: 5,
        maxRequests: 5,
        maxToolCalls: 5,
        maxWallClockSeconds: 60,
      }
    );

    expect(exhausted?.name).toBe('iterations');
  });

  it('reports the requests before the calls of tool', async () => {
    const { firstExhaustedBudget } = await import('../src/runtime/budgets.js');

    const exhausted = firstExhaustedBudget(
      {
        wallClockSeconds: 0,
        iterations: 0,
        requests: 5,
        toolCalls: 5,
      },
      {
        maxIterations: 5,
        maxRequests: 5,
        maxToolCalls: 5,
        maxWallClockSeconds: 60,
      }
    );

    expect(exhausted?.name).toBe('requests');
  });

  it('reports the calls of tool when they are the only budget that is exhausted', async () => {
    const { firstExhaustedBudget } = await import('../src/runtime/budgets.js');

    const exhausted = firstExhaustedBudget(
      {
        wallClockSeconds: 0,
        iterations: 0,
        requests: 0,
        toolCalls: 5,
      },
      {
        maxIterations: 5,
        maxRequests: 5,
        maxToolCalls: 5,
        maxWallClockSeconds: 60,
      }
    );

    expect(exhausted?.name).toBe('tool-calls');
  });
});
