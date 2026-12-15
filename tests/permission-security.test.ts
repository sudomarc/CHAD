/**
 * The security of the permissions: the refusals, and the attempts of
 * bypass.
 *
 * The policy is deny by default, the approval is scoped to one call, and
 * a tool that is not registered is never executed.
 */

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Task } from '../src/domain/contracts.js';
import type { Message, ToolCallId, ToolResult } from '../src/domain/contracts.js';
import type { RuntimeEvent } from '../src/domain/events.js';
import type { ModelResponse, Provider, ToolSchema } from '../src/gateway/contracts.js';
import { AgentLoop } from '../src/runtime/loop.js';
import type { PermissionRequest } from '../src/runtime/loop.js';
import {
  ConfiguredPermissionPolicy,
  DefaultDenyPolicy,
  ReadOnlyPolicy,
  createDefaultRules,
  createStrictRules,
} from '../src/runtime/permissions/policy.js';
import { DEFAULT_SANDBOX_POLICY } from '../src/runtime/permissions/sandbox.js';
import { BaseTool, ToolRegistry } from '../src/runtime/tools/base.js';
import type { ToolContext } from '../src/runtime/tools/base.js';

// ============================================================================
// Test doubles
// ============================================================================

/** A tool that records every call it receives. */
class RecordingTool extends BaseTool {
  readonly calls: unknown[] = [];

  constructor(name = 'echo') {
    super({
      name,
      description: 'Echo the given text',
      inputSchema: z.object({ text: z.string() }),
      risk: 'read',
      permission: 'ask',
      timeoutSeconds: 5,
    });
  }

  protected async execute(args: unknown, _context: ToolContext): Promise<ToolResult> {
    this.calls.push(args);
    const { text } = args as { text: string };
    return { toolCallId: '' as ToolCallId, name: this.spec.name, output: text };
  }
}

/** Provider that replays a scripted list of responses. */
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
      contextWindow: 4096,
    };
  }

  async request(_model: string, _messages: readonly Message[], _tools: readonly ToolSchema[]) {
    const next = this.script.shift();
    if (!next) throw new Error('ScriptedProvider ran out of responses');
    return next;
  }
}

function response(content: string, toolCalls: ModelResponse['toolCalls'] = []): ModelResponse {
  return {
    content,
    toolCalls,
    stopReason: toolCalls.length > 0 ? 'tool_use' : 'end_turn',
    model: 'scripted-model',
  };
}

const limits = {
  maxIterations: 5,
  maxRequests: 10,
  maxToolCalls: 10,
  maxWallClockSeconds: 30,
  maxOutputBytes: 10_000,
};

/** Run a loop and collect its events. */
async function run(
  provider: Provider,
  options: {
    readonly registry: ToolRegistry;
    readonly policy: ConfiguredPermissionPolicy | DefaultDenyPolicy | ReadOnlyPolicy;
    readonly permissionResolver?: (request: PermissionRequest) => Promise<'allow' | 'deny'>;
  }
): Promise<{ events: RuntimeEvent[]; task: Task }> {
  const events: RuntimeEvent[] = [];
  const task = new Task('task-permissions', 'do the thing');

  const loop = new AgentLoop({
    task,
    provider,
    registry: options.registry,
    model: 'scripted-model',
    policy: options.policy,
    sandboxPolicy: DEFAULT_SANDBOX_POLICY,
    limits,
    ...(options.permissionResolver ? { permissionResolver: options.permissionResolver } : {}),
    onEvent: {
      emit: async (event) => {
        events.push(event);
      },
    },
  });

  await loop.run();
  return { events, task };
}

// ============================================================================
// Tests
// ============================================================================

describe('the tools that are not registered', () => {
  it('denies an unknown tool, and never executes it', async () => {
    const registry = new ToolRegistry();
    const tool = new RecordingTool('echo');
    registry.register(tool);

    const provider = new ScriptedProvider([
      response('calling a tool that does not exist', [
        { id: 'call-1' as ToolCallId, name: 'destroy_everything', arguments: { text: 'x' } },
      ]),
    ]);

    const { events, task } = await run(provider, {
      registry,
      policy: new ConfiguredPermissionPolicy([{ tool: '*', decision: 'allow' }]),
    });

    // The tool was not executed.
    expect(tool.calls).toEqual([]);
    // The refusal is in the results of the task.
    const result = task.results.find((entry) => entry.toolCallId === 'call-1');
    expect(result?.error).toMatch(/unknown tool/i);
    // And in the events.
    const completed = events.find((event) => event.type === 'tool_completed');
    expect(completed).toMatchObject({ payload: { ok: false } });
  });
});

describe('the bypasses of the policy', () => {
  it('never asks the user when the policy denies', async () => {
    const registry = new ToolRegistry();
    const tool = new RecordingTool('echo');
    registry.register(tool);

    const provider = new ScriptedProvider([
      response('calling echo', [
        { id: 'call-1' as ToolCallId, name: 'echo', arguments: { text: 'x' } },
      ]),
    ]);

    let asked = 0;
    const { events } = await run(provider, {
      registry,
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'deny' }]),
      permissionResolver: async () => {
        asked++;
        return 'allow';
      },
    });

    // The resolver was not called: a denial of the policy is not an
    // approval that the user can give.
    expect(asked).toBe(0);
    expect(tool.calls).toEqual([]);
    const permission = events.find((event) => event.type === 'permission_required');
    expect(permission).toMatchObject({ payload: { decision: 'deny' } });
  });

  it('denies a call when no user can answer', async () => {
    const registry = new ToolRegistry();
    const tool = new RecordingTool('echo');
    registry.register(tool);

    const provider = new ScriptedProvider([
      response('calling echo', [
        { id: 'call-1' as ToolCallId, name: 'echo', arguments: { text: 'x' } },
      ]),
    ]);

    // No resolver: the run must fail closed.
    const { events } = await run(provider, {
      registry,
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'ask' }]),
    });

    expect(tool.calls).toEqual([]);
    const failed = events.find((event) => event.type === 'task_failed');
    expect(failed).toMatchObject({
      payload: { error: expect.stringMatching(/permission/i) },
    });
  });

  it('denies everything when the policy denies everything', async () => {
    const registry = new ToolRegistry();
    const tool = new RecordingTool('echo');
    registry.register(tool);

    const provider = new ScriptedProvider([
      response('calling echo', [
        { id: 'call-1' as ToolCallId, name: 'echo', arguments: { text: 'x' } },
      ]),
    ]);

    const { events } = await run(provider, {
      registry,
      policy: new DefaultDenyPolicy(),
      permissionResolver: async () => 'allow',
    });

    expect(tool.calls).toEqual([]);
    const permission = events.find((event) => event.type === 'permission_required');
    expect(permission).toMatchObject({ payload: { decision: 'deny' } });
  });

  it('refuses the arguments that do not match the schema', async () => {
    const registry = new ToolRegistry();
    const tool = new RecordingTool('echo');
    registry.register(tool);

    const provider = new ScriptedProvider([
      response('calling echo with the wrong arguments', [
        { id: 'call-1' as ToolCallId, name: 'echo', arguments: { text: 42 } },
      ]),
    ]);

    const { task } = await run(provider, {
      registry,
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
    });

    // The tool was not executed with arguments that are not its own.
    expect(tool.calls).toEqual([]);
    const result = task.results.find((entry) => entry.toolCallId === 'call-1');
    expect(result?.error).toBeTruthy();
  });
});

describe('the scope of the approval', () => {
  it('asks once for every call', async () => {
    const registry = new ToolRegistry();
    const tool = new RecordingTool('echo');
    registry.register(tool);

    const provider = new ScriptedProvider([
      response('calling echo twice', [
        { id: 'call-1' as ToolCallId, name: 'echo', arguments: { text: 'one' } },
        { id: 'call-2' as ToolCallId, name: 'echo', arguments: { text: 'two' } },
      ]),
      response('done'),
    ]);

    const requests: PermissionRequest[] = [];
    await run(provider, {
      registry,
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'ask' }]),
      permissionResolver: async (request) => {
        requests.push(request);
        return 'allow';
      },
    });

    // Every call has its own approval: an approval never covers another
    // call.
    expect(requests.map((request) => request.toolCallId)).toEqual(['call-1', 'call-2']);
    expect(requests[0]?.arguments).toMatchObject({ text: 'one' });
    expect(requests[1]?.arguments).toMatchObject({ text: 'two' });
  });

  it('does not execute the call that the user refused', async () => {
    const registry = new ToolRegistry();
    const tool = new RecordingTool('echo');
    registry.register(tool);

    const provider = new ScriptedProvider([
      response('calling echo twice', [
        { id: 'call-1' as ToolCallId, name: 'echo', arguments: { text: 'one' } },
        { id: 'call-2' as ToolCallId, name: 'echo', arguments: { text: 'two' } },
      ]),
      response('done'),
    ]);

    let index = 0;
    await run(provider, {
      registry,
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'ask' }]),
      permissionResolver: async () => {
        index++;
        return index === 1 ? 'deny' : 'allow';
      },
    });

    // Only the second call ran.
    expect(tool.calls).toEqual([{ text: 'two' }]);
  });
});

describe('the rules of the policy', () => {
  it('denies the tools that no rule names', () => {
    const policy = new ConfiguredPermissionPolicy([{ tool: 'read', decision: 'allow' }]);

    expect(policy.decide('read', {})).toBe('allow');
    expect(policy.decide('shell', {})).toBe('deny');
  });

  it('matches the arguments of a rule', () => {
    // The rule that carries patterns is the specific one: it wins over
    // the rule that names only the tool, whatever the order is.
    const policy = new ConfiguredPermissionPolicy([
      { tool: 'write', decision: 'ask' },
      { tool: 'write', decision: 'deny', patterns: { path: '.*\\.env$' } },
    ]);

    expect(policy.decide('write', { path: 'src/main.ts' })).toBe('ask');
    expect(policy.decide('write', { path: 'config/.env' })).toBe('deny');
  });

  it('lets the read-only tools pass, and refuses the others', () => {
    const policy = new ReadOnlyPolicy();

    expect(policy.decide('read', {})).toBe('allow');
    expect(policy.decide('git_diff', {})).toBe('allow');
    expect(policy.decide('write', {})).toBe('deny');
    expect(policy.decide('shell', {})).toBe('deny');
    expect(policy.decide('git_push', {})).toBe('deny');
  });

  it('asks before the writes and the commands of the default rules', () => {
    const policy = new ConfiguredPermissionPolicy(createDefaultRules());

    expect(policy.decide('read', {})).toBe('allow');
    expect(policy.decide('write', {})).toBe('ask');
    expect(policy.decide('shell', {})).toBe('ask');
    expect(policy.decide('git_push', {})).toBe('ask');
  });

  it('refuses the writes and the commands of the strict rules', () => {
    const policy = new ConfiguredPermissionPolicy(createStrictRules());

    expect(policy.decide('read', {})).toBe('allow');
    expect(policy.decide('write', {})).toBe('deny');
    expect(policy.decide('shell', {})).toBe('deny');
  });
});
