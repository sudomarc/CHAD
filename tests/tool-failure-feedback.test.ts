/**
 * The failures of the tools, and the turn that follows them.
 *
 * A tool that fails must be seen by the model: the message that goes
 * back to the provider carries the reason of the failure, and not an
 * empty output. The reason why the provider stopped is honoured too: a
 * response that stopped because of an error is a failure, and a
 * response that was cut short is not a success.
 */

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Task } from '../src/domain/contracts.js';
import type { Message, ToolCallId, ToolResult } from '../src/domain/contracts.js';
import type { ModelResponse, Provider, ToolSchema } from '../src/gateway/contracts.js';
import { AgentLoop } from '../src/runtime/loop.js';
import type { PermissionRequest } from '../src/runtime/loop.js';
import { ConfiguredPermissionPolicy } from '../src/runtime/permissions/policy.js';
import { DEFAULT_SANDBOX_POLICY } from '../src/runtime/permissions/sandbox.js';
import { BaseTool, ToolRegistry } from '../src/runtime/tools/base.js';
import type { ToolContext } from '../src/runtime/tools/base.js';

// ============================================================================
// Test doubles
// ============================================================================

/** A tool that always fails. */
class FailingTool extends BaseTool {
  readonly calls: unknown[] = [];

  constructor() {
    super({
      name: 'failing',
      description: 'A tool that fails',
      inputSchema: z.object({ text: z.string() }),
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 5,
    });
  }

  protected async execute(args: unknown, _context: ToolContext): Promise<ToolResult> {
    this.calls.push(args);
    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      error: 'the tool could not do it',
    };
  }
}

/** A tool that answers. */
class EchoTool extends BaseTool {
  readonly calls: unknown[] = [];

  constructor() {
    super({
      name: 'echo',
      description: 'Echo the given text',
      inputSchema: z.object({ text: z.string() }),
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 5,
    });
  }

  protected async execute(args: unknown, _context: ToolContext): Promise<ToolResult> {
    this.calls.push(args);
    const { text } = args as { text: string };
    return { toolCallId: '' as ToolCallId, name: this.spec.name, output: text };
  }
}

/** Provider that replays a scripted list of responses, and keeps what it receives. */
class ScriptedProvider implements Provider {
  readonly name = 'scripted';
  readonly received: Message[][] = [];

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

  async request(_model: string, messages: readonly Message[], _tools: readonly ToolSchema[]) {
    this.received.push([...messages]);
    const next = this.script.shift();
    if (!next) throw new Error('ScriptedProvider ran out of responses');
    return next;
  }
}

function response(
  content: string,
  toolCalls: ModelResponse['toolCalls'] = [],
  stopReason: ModelResponse['stopReason'] = toolCalls.length > 0 ? 'tool_use' : 'end_turn'
): ModelResponse {
  return { content, toolCalls, stopReason, model: 'scripted-model' };
}

/** A call of a tool. */
function call(name: string, args: Record<string, unknown>, id = 'call-1') {
  return { id: id as ToolCallId, name, arguments: args };
}

const limits = {
  maxIterations: 5,
  maxRequests: 10,
  maxToolCalls: 10,
  maxWallClockSeconds: 30,
  maxOutputBytes: 10_000,
};

/** Run a loop with a provider and a registry. */
async function run(
  provider: Provider,
  registry: ToolRegistry,
  options: {
    readonly policy?: ConfiguredPermissionPolicy;
    readonly permissionResolver?: (request: PermissionRequest) => Promise<'allow' | 'deny'>;
  } = {}
) {
  const task = new Task('task-failure', 'do the thing');

  const loop = new AgentLoop({
    task,
    provider,
    registry,
    model: 'scripted-model',
    policy: options.policy ?? new ConfiguredPermissionPolicy([{ tool: '*', decision: 'allow' }]),
    sandboxPolicy: DEFAULT_SANDBOX_POLICY,
    limits,
    ...(options.permissionResolver ? { permissionResolver: options.permissionResolver } : {}),
  });

  const report = await loop.run();
  return { report, task };
}

// ============================================================================
// The tests
// ============================================================================

describe('the failure of a tool', () => {
  it('is carried to the model, and the model can answer it', async () => {
    const registry = new ToolRegistry();
    registry.register(new FailingTool());

    const provider = new ScriptedProvider([
      response('I will try the tool.', [call('failing', { text: 'go' })]),
      response('The tool failed, I will say so.'),
    ]);

    const { report, task } = await run(provider, registry);

    // The run went on after the failure: the model saw it.
    expect(report.outcome).toBe('completed');
    expect(report.requests).toBe(2);

    // The message that went back to the provider says what failed.
    const second = provider.received[1] ?? [];
    const toolMessage = second.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toContain('the tool could not do it');
    // The model is told that the tool failed, and not that it returned
    // nothing.
    expect(toolMessage?.content).not.toBe('');

    // The failure is in the results of the task too.
    expect(task.results[0]?.error).toBe('the tool could not do it');
  });

  it('carries the refusal of the arguments of a tool to the model', async () => {
    const registry = new ToolRegistry();
    registry.register(new EchoTool());

    const provider = new ScriptedProvider([
      // The arguments do not match the schema: the tool refuses them.
      response('I will try the tool.', [call('echo', { wrong: 'go' })]),
      response('The arguments were refused.'),
    ]);

    const { report } = await run(provider, registry);

    expect(report.outcome).toBe('completed');

    const second = provider.received[1] ?? [];
    const toolMessage = second.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toContain('Validation failed');
  });

  it('carries the refusal of the user to the model', async () => {
    const registry = new ToolRegistry();
    registry.register(new EchoTool());

    const provider = new ScriptedProvider([
      response('I will try the tool.', [call('echo', { text: 'go' })]),
      response('The user refused, I will not try again.'),
    ]);

    const { report } = await run(provider, registry, {
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'ask' }]),
      permissionResolver: async () => 'deny',
    });

    expect(report.outcome).toBe('completed');

    const second = provider.received[1] ?? [];
    const toolMessage = second.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toContain('Permission denied by user');
  });

  it('carries the refusal of a call that the provider could not build', async () => {
    const registry = new ToolRegistry();
    registry.register(new EchoTool());

    const broken = {
      id: 'call-1' as ToolCallId,
      name: 'echo',
      arguments: {},
      error: 'the arguments are not valid JSON',
    };

    const provider = new ScriptedProvider([
      response('I will try the tool.', [broken]),
      response('The call was malformed.'),
    ]);

    const { report } = await run(provider, registry);

    expect(report.outcome).toBe('completed');

    const second = provider.received[1] ?? [];
    const toolMessage = second.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toContain('the arguments are not valid JSON');
  });

  it('carries the refusal of a tool that is not registered to the model', async () => {
    const provider = new ScriptedProvider([
      response('I will try the tool.', [call('missing', { text: 'go' })]),
      response('The tool does not exist.'),
    ]);

    const { report } = await run(provider, new ToolRegistry());

    expect(report.outcome).toBe('completed');

    const second = provider.received[1] ?? [];
    const toolMessage = second.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toContain('Unknown tool: missing');
  });
});

describe('the reason why the provider stopped', () => {
  it('ends the run as a failure when the provider stopped with an error', async () => {
    const provider = new ScriptedProvider([response('the provider could not answer', [], 'error')]);

    const { report } = await run(provider, new ToolRegistry());

    expect(report.outcome).toBe('failed');
    expect(report.error).toMatch(/provider error/i);
    // The provider was not asked again.
    expect(provider.received).toHaveLength(1);
  });

  it('reports a run that was cut short when the model reached the limit', async () => {
    const provider = new ScriptedProvider([
      response('the answer was cut in the middle', [], 'max_tokens'),
    ]);

    const { report } = await run(provider, new ToolRegistry());

    expect(report.outcome).toBe('stopped');
    expect(report.error).toMatch(/cut short/i);
    expect(provider.received).toHaveLength(1);
  });

  it('does not execute the calls of a response that was cut short', async () => {
    const registry = new ToolRegistry();
    const tool = new EchoTool();
    registry.register(tool);

    const provider = new ScriptedProvider([
      response('half a call', [call('echo', { text: 'go' })], 'max_tokens'),
    ]);

    const { report } = await run(provider, registry);

    expect(report.outcome).toBe('stopped');
    // The call was not run: the answer was cut in the middle.
    expect(tool.calls).toHaveLength(0);
  });
});
