/**
 * Tool safeguards: workspace containment and the git command hardening.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '../src/domain/contracts.js';
import { WorkspaceEscapeError, resolveWithin } from '../src/runtime/tools/base.js';
import { GitDiffTool, GitLogTool, GitStatusTool } from '../src/runtime/tools/git.js';
import type { ShellTool } from '../src/runtime/tools/shell.js';

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chad-tools-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

describe('resolveWithin', () => {
  it('accepts a file inside the workspace', () => {
    expect(resolveWithin(workspace, 'src', 'index.ts')).toBe(resolve(workspace, 'src', 'index.ts'));
  });

  it('accepts the workspace itself', () => {
    expect(resolveWithin(workspace)).toBe(resolve(workspace));
  });

  it('rejects a path that leaves the workspace', () => {
    expect(() => resolveWithin(workspace, '..', 'outside.txt')).toThrow(WorkspaceEscapeError);
  });

  it('rejects a sibling directory that shares the workspace prefix', () => {
    const _sibling = `${workspace}-evil`;
    expect(() => resolveWithin(workspace, '..', `${workspace}-evil`, 'secret.txt')).toThrow(
      WorkspaceEscapeError
    );
  });

  it('rejects an absolute path outside the workspace', () => {
    expect(() => resolveWithin(workspace, '/etc/passwd')).toThrow(WorkspaceEscapeError);
  });
});

describe('git tools', () => {
  /** Records the commands a git tool runs instead of running git. */
  class RecordingShell {
    readonly commands: string[][] = [];

    async call(args: { command: string[] }): Promise<ToolResult> {
      this.commands.push(args.command);
      return { toolCallId: 'call-1', name: 'shell', output: 'ok' };
    }
  }

  const context = {
    workspaceRoot: workspace,
    abortSignal: new AbortController().signal,
  };

  it('disables the command-executing git configuration for status', async () => {
    const shell = new RecordingShell();
    const tool = new GitStatusTool(shell as unknown as ShellTool);

    await tool.call({}, context);

    const command = shell.commands[0] ?? [];
    expect(command).toContain('status');
    expect(command.join(' ')).toContain('core.fsmonitor=false');
  });

  it('disables external diff drivers for diff', async () => {
    const shell = new RecordingShell();
    const tool = new GitDiffTool(shell as unknown as ShellTool);

    await tool.call({}, context);

    const command = shell.commands[0] ?? [];
    expect(command).toContain('diff');
    expect(command).toContain('--no-ext-diff');
    expect(command).toContain('--no-textconv');
    expect(command.join(' ')).toContain('diff.external=');
  });

  it('disables the command-executing git configuration for log', async () => {
    const shell = new RecordingShell();
    const tool = new GitLogTool(shell as unknown as ShellTool);

    await tool.call({}, context);

    const command = shell.commands[0] ?? [];
    expect(command).toContain('log');
    expect(command.join(' ')).toContain('core.fsmonitor=false');
  });
});
