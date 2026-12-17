/**
 * The execution of the commands: the bounds, the stop, and the tree of
 * the processes.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ShellTool } from '../src/runtime/tools/shell.js';
import { MAX_COMMAND_OUTPUT_BYTES } from '../src/runtime/tools/shell.js';

let workspace = '';

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chad-shell-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

/** The context of a call of the tool. */
function context(signal?: AbortSignal) {
  return {
    workspaceRoot: workspace,
    abortSignal: signal ?? new AbortController().signal,
  };
}

describe('the execution of a command', () => {
  it('runs the command and returns its output', async () => {
    const tool = new ShellTool();

    const result = await tool.call({ command: ['echo', 'hello'], timeoutSeconds: 10 }, context());

    expect(result.error).toBeUndefined();
    expect(result.output?.trim()).toBe('hello');
    expect(result.exitCode).toBe(0);
    // The command ran: the result names it for the report of the run.
    expect(result.command).toBe('echo hello');
  });

  it('reports the exit code and the error output of a command that fails', async () => {
    const tool = new ShellTool();

    const result = await tool.call(
      { command: ['sh', '-c', 'echo the reason >&2; exit 3'], timeoutSeconds: 10 },
      context()
    );

    expect(result.error).toMatch(/exited with code 3/);
    expect(result.error).toContain('the reason');
    expect(result.exitCode).toBe(3);
  });

  it('keeps the command in the workspace', async () => {
    const tool = new ShellTool();

    // The working directory is resolved through its links: a directory of
    // the workspace cannot point outside of it.
    const result = await tool.call(
      { command: ['pwd'], cwd: '/etc', timeoutSeconds: 10 },
      context()
    );

    expect(result.error).toMatch(/escape|outside/i);
  });

  it('does not run the command when the signal is already given', async () => {
    const tool = new ShellTool();
    const controller = new AbortController();
    controller.abort();

    const result = await tool.call(
      { command: ['echo', 'hello'], timeoutSeconds: 10 },
      context(controller.signal)
    );

    expect(result.error).toMatch(/cancelled/i);
    // The command never started: it is not a check that ran and failed.
    expect(result.command).toBeUndefined();
  });
});

describe('the bounds of the output', () => {
  it('bounds the output of a command that prints without end', async () => {
    const tool = new ShellTool();

    // The command prints more than the bound: the output is cut, and the
    // cut is reported.
    const result = await tool.call(
      {
        command: [
          'sh',
          '-c',
          `head -c $(( ${MAX_COMMAND_OUTPUT_BYTES} * 2 )) /dev/zero | tr '\\0' 'x'`,
        ],
        timeoutSeconds: 30,
      },
      context()
    );

    expect(result.truncated).toBe(true);
    expect(result.output).toContain('output truncated');
    // The output that is kept does not exceed the bound.
    expect(Buffer.byteLength(result.output ?? '')).toBeLessThanOrEqual(
      MAX_COMMAND_OUTPUT_BYTES + 200
    );
    // The number of bytes that the command produced is reported.
    expect(result.outputLength).toBeGreaterThan(MAX_COMMAND_OUTPUT_BYTES);
  });

  it('does not report a cut when the output fits', async () => {
    const tool = new ShellTool();

    const result = await tool.call({ command: ['echo', 'small'], timeoutSeconds: 10 }, context());

    expect(result.truncated).toBe(false);
    expect(result.output).not.toContain('output truncated');
  });
});

describe('the stop of a command', () => {
  it('stops a command that takes too long', async () => {
    const tool = new ShellTool();

    const started = Date.now();
    const result = await tool.call({ command: ['sleep', '30'], timeoutSeconds: 1 }, context());
    const elapsed = Date.now() - started;

    expect(result.error).toMatch(/timed out|cancelled/i);
    // The command did not run to its end.
    expect(elapsed).toBeLessThan(10_000);
  });

  it('stops a command when the run is cancelled', async () => {
    const tool = new ShellTool();
    const controller = new AbortController();

    const call = tool.call(
      { command: ['sleep', '30'], timeoutSeconds: 30 },
      context(controller.signal)
    );

    // The command is given time to start, then the run is cancelled.
    await new Promise((resolve) => setTimeout(resolve, 200));
    controller.abort();

    const result = await call;

    expect(result.error).toMatch(/timed out|cancelled/i);
  });

  it('stops the processes that the command started', async () => {
    const tool = new ShellTool();

    // The command starts a child that sleeps, and then waits for it. The
    // child must not survive the stop of the command.
    const marker = join(workspace, 'child.pid');
    const result = await tool.call(
      {
        command: ['sh', '-c', `sh -c 'echo $$ > ${marker}; sleep 30' & wait`],
        timeoutSeconds: 2,
      },
      context()
    );

    expect(result.error).toMatch(/timed out|cancelled/i);

    // The child is gone: the process cannot be signalled any more.
    const { readFile } = await import('node:fs/promises');
    const pid = Number.parseInt((await readFile(marker, 'utf-8')).trim(), 10);
    expect(Number.isNaN(pid)).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 200));

    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
  });
});
