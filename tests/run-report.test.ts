/**
 * The report of a run: it says what happened, and nothing else.
 *
 * The files that the tools changed, the checks that ran, and the things
 * that were not verified.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Task } from '../src/domain/contracts.js';
import type { Message, ToolCallId, ToolResult } from '../src/domain/contracts.js';
import type { ModelResponse, Provider, ToolSchema } from '../src/gateway/contracts.js';
import { AgentLoop } from '../src/runtime/loop.js';
import { ConfiguredPermissionPolicy } from '../src/runtime/permissions/policy.js';
import { DEFAULT_SANDBOX_POLICY } from '../src/runtime/permissions/sandbox.js';
import { BaseTool, ToolRegistry } from '../src/runtime/tools/base.js';
import type { ToolContext } from '../src/runtime/tools/base.js';

// ============================================================================
// Test doubles
// ============================================================================

/** A tool that changes a file. */
class WriteTool extends BaseTool {
  constructor(private readonly path: string) {
    super({
      name: 'write',
      description: 'Write a file',
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      risk: 'write',
      permission: 'read-only',
      timeoutSeconds: 5,
    });
  }

  protected async execute(args: unknown, _context: ToolContext): Promise<ToolResult> {
    const { path, content } = args as { path: string; content: string };
    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      output: `Written ${path}`,
      diff: { path: path ?? this.path, before: '', after: content },
    };
  }
}

/** A tool that reads a file. */
class ReadTool extends BaseTool {
  constructor(private readonly failure?: string) {
    super({
      name: 'read',
      description: 'Read a file',
      inputSchema: z.object({ path: z.string() }),
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 5,
    });
  }

  protected async execute(args: unknown, _context: ToolContext): Promise<ToolResult> {
    const { path } = args as { path: string };
    if (this.failure) {
      return { toolCallId: '' as ToolCallId, name: this.spec.name, error: this.failure };
    }
    return { toolCallId: '' as ToolCallId, name: this.spec.name, output: `the content of ${path}` };
  }
}

/** A tool that runs a command. */
class ShellTool extends BaseTool {
  constructor(
    private readonly command: string,
    private readonly failure?: string
  ) {
    super({
      name: 'shell',
      description: 'Run a command',
      inputSchema: z.object({ command: z.array(z.string()) }),
      risk: 'execute',
      permission: 'read-only',
      timeoutSeconds: 5,
    });
  }

  protected async execute(_args: unknown, _context: ToolContext): Promise<ToolResult> {
    if (this.failure) {
      return {
        toolCallId: '' as ToolCallId,
        name: this.spec.name,
        error: this.failure,
        command: this.command,
      };
    }
    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      output: 'ok',
      command: this.command,
    };
  }
}

/** A tool that always fails. */
class FailingTool extends BaseTool {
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

  protected async execute(_args: unknown, _context: ToolContext): Promise<ToolResult> {
    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      error: 'the tool could not do it',
    };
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
      contextWindow: 8192,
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

let workspace = '';

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chad-report-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

/** Run a loop with a provider and a registry. */
async function run(provider: Provider, registry: ToolRegistry) {
  const task = new Task('task-report', 'do the thing');

  const loop = new AgentLoop({
    task,
    provider,
    registry,
    model: 'scripted-model',
    policy: new ConfiguredPermissionPolicy([{ tool: '*', decision: 'allow' }]),
    sandboxPolicy: DEFAULT_SANDBOX_POLICY,
    limits,
    workspaceRoot: workspace,
  });

  return loop.run();
}

// ============================================================================
// The tests
// ============================================================================

describe('the report of a run', () => {
  it('names the files that the tools changed', async () => {
    const registry = new ToolRegistry();
    registry.register(new WriteTool('notes.md'));

    const provider = new ScriptedProvider([
      response('I will write the file.', [call('write', { path: 'notes.md', content: 'hello' })]),
      response('The file is written.'),
    ]);

    const report = await run(provider, registry);

    expect(report.filesChanged).toEqual([join(workspace, 'notes.md')]);
    // The change was not read back: the report says so.
    expect(report.unverified.some((note) => note.includes('notes.md'))).toBe(true);
  });

  it('does not say that a file was verified when it was read back', async () => {
    const registry = new ToolRegistry();
    registry.register(new WriteTool('notes.md'));
    registry.register(new ReadTool());

    const provider = new ScriptedProvider([
      response('I will write the file.', [call('write', { path: 'notes.md', content: 'hello' })]),
      response('I will read it back.', [call('read', { path: 'notes.md' }, 'call-2')]),
      response('The file is written.'),
    ]);

    const report = await run(provider, registry);

    expect(report.filesChanged).toEqual([join(workspace, 'notes.md')]);
    // The file was read after the change: nothing is unverified.
    expect(report.unverified).toEqual([]);
  });

  it('names the checks that ran, with their outcome', async () => {
    const registry = new ToolRegistry();
    registry.register(new ShellTool('bun test'));

    const provider = new ScriptedProvider([
      response('I will run the tests.', [call('shell', { command: ['bun', 'test'] })]),
      response('The tests pass.'),
    ]);

    const report = await run(provider, registry);

    expect(report.checksRun).toEqual(['bun test — passed']);
    // The answer says that a check ran, and a check ran.
    expect(report.unverified).toEqual([]);
  });

  it('names a check that failed', async () => {
    const registry = new ToolRegistry();
    registry.register(new ShellTool('bun test', 'the tests failed'));

    const provider = new ScriptedProvider([
      response('I will run the tests.', [call('shell', { command: ['bun', 'test'] })]),
      response('The tests failed.'),
    ]);

    const report = await run(provider, registry);

    expect(report.checksRun).toEqual(['bun test — failed: the tests failed']);
    // The tool failed: the run does not know what it would have done.
    expect(report.unverified).toContain('the tool shell failed: the tests failed');
  });

  it('names a tool that failed', async () => {
    const registry = new ToolRegistry();
    registry.register(new FailingTool());

    const provider = new ScriptedProvider([
      response('I will try.', [call('failing', { text: 'go' })]),
      response('It failed.'),
    ]);

    const report = await run(provider, registry);

    expect(report.unverified).toContain('the tool failing failed: the tool could not do it');
  });

  it('does not say that a tool failed when the call never ran', async () => {
    // The call of an unknown tool is never executed: it did not fail.
    const provider = new ScriptedProvider([
      response('I will call a tool that does not exist.', [call('missing', {})]),
      response('It does not exist.'),
    ]);

    const report = await run(provider, new ToolRegistry());

    expect(report.unverified).toContain(
      'the call of the tool missing was not completed: Unknown tool: missing'
    );
    expect(report.unverified.some((note) => note.includes('the tool missing failed'))).toBe(false);
  });

  it('reports nothing when the run changed nothing', async () => {
    const provider = new ScriptedProvider([response('Nothing to do.')]);

    const report = await run(provider, new ToolRegistry());

    expect(report.filesChanged).toEqual([]);
    expect(report.checksRun).toEqual([]);
    expect(report.unverified).toEqual([]);
  });

  it('does not invent a check when the answer claims one', async () => {
    const provider = new ScriptedProvider([response('I ran the tests and they pass.')]);

    const report = await run(provider, new ToolRegistry());

    // No check ran: the claim of the answer is not verified.
    expect(report.checksRun).toEqual([]);
    expect(report.unverified.some((note) => note.includes('no check ran in this run'))).toBe(true);
  });

  it('does not count a failed read as a read back', async () => {
    const registry = new ToolRegistry();
    registry.register(new WriteTool('notes.md'));
    registry.register(new ReadTool('the read was refused'));

    const provider = new ScriptedProvider([
      response('I will write the file.', [call('write', { path: 'notes.md', content: 'hello' })]),
      response('I will read it back.', [call('read', { path: 'notes.md' }, 'call-2')]),
      response('The file is written.'),
    ]);

    const report = await run(provider, registry);

    expect(report.unverified.some((note) => note.includes('was not read back'))).toBe(true);
  });

  it('knows one file under two spellings of its path', async () => {
    const registry = new ToolRegistry();
    registry.register(new WriteTool('notes.md'));
    registry.register(new ReadTool());

    const provider = new ScriptedProvider([
      response('I will write the file.', [
        call('write', { path: 'notes.md', content: 'hello' }),
        call('write', { path: './notes.md', content: 'hello again' }, 'call-2'),
      ]),
      response('I will read it back.', [call('read', { path: './notes.md' }, 'call-3')]),
      response('The file is written.'),
    ]);

    const report = await run(provider, registry);

    expect(report.filesChanged).toEqual([join(workspace, 'notes.md')]);
    expect(report.unverified).toEqual([]);
  });

  it('does not doubt an answer that claims no check', async () => {
    const provider = new ScriptedProvider([response('I ran into an error; no tests were run.')]);

    const report = await run(provider, new ToolRegistry());

    expect(report.checksRun).toEqual([]);
    expect(report.unverified).toEqual([]);
  });
});
