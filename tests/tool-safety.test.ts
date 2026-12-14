/**
 * Tool safeguards: workspace containment and the git command hardening.
 */

import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '../src/domain/contracts.js';
import { WorkspaceEscapeError, resolveWithin } from '../src/runtime/tools/base.js';
import { GrepTool, ReadTool, WriteTool } from '../src/runtime/tools/filesystem.js';
import { GitDiffTool, GitLogTool, GitStatusTool } from '../src/runtime/tools/git.js';
import { ShellTool } from '../src/runtime/tools/shell.js';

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

describe('the filesystem tools', () => {
  // The workspace is created before each test: the context is built inside
  // the tests, not when the suite is declared.
  const toolContext = () => ({
    workspaceRoot: workspace,
    abortSignal: new AbortController().signal,
  });

  it('refuses to read a file that holds a secret', async () => {
    await writeFile(join(workspace, '.env'), 'API_KEY=super-secret\n', 'utf-8');
    const tool = new ReadTool();

    const result = await tool.call({ path: '.env' }, toolContext());

    expect(result.error).toMatch(/secret/i);
    expect(result.output).toBeUndefined();
  });

  it('refuses to read a private key', async () => {
    await writeFile(join(workspace, 'server.pem'), '-----BEGIN PRIVATE KEY-----\n', 'utf-8');
    const tool = new ReadTool();

    const result = await tool.call({ path: 'server.pem' }, toolContext());

    expect(result.error).toMatch(/secret/i);
  });

  it('does not search the content of a file that holds a secret', async () => {
    await writeFile(join(workspace, '.env'), 'API_KEY=super-secret\n', 'utf-8');
    const tool = new GrepTool();

    const result = await tool.call({ pattern: 'super-secret' }, toolContext());

    expect(result.output).toBe('(no matches)');
  });

  it('reads a file inside the workspace', async () => {
    await writeFile(join(workspace, 'note.txt'), 'hello\n', 'utf-8');
    const tool = new ReadTool();

    const result = await tool.call({ path: 'note.txt' }, toolContext());

    expect(result.output).toBe('hello\n');
  });

  it('refuses to read through a symbolic link that leaves the workspace', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'chad-outside-'));
    try {
      await writeFile(join(outside, 'private.txt'), 'private\n', 'utf-8');
      await symlink(outside, join(workspace, 'link'));

      const tool = new ReadTool();
      const result = await tool.call({ path: 'link/private.txt' }, toolContext());

      expect(result.error).toMatch(/escapes workspace/i);
      expect(result.output).toBeUndefined();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses to write through a symbolic link that leaves the workspace', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'chad-outside-'));
    try {
      await writeFile(join(outside, 'private.txt'), 'private\n', 'utf-8');
      await symlink(outside, join(workspace, 'link'));

      const tool = new WriteTool();
      const result = await tool.call(
        { path: 'link/private.txt', content: 'overwritten' },
        toolContext()
      );

      expect(result.error).toMatch(/escapes workspace/i);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses to run a command in a directory outside the workspace', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'chad-outside-'));
    try {
      await symlink(outside, join(workspace, 'link'));

      const tool = new ShellTool();
      const result = await tool.call({ command: ['pwd'], cwd: 'link' }, toolContext());

      expect(result.error).toMatch(/escapes workspace/i);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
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

  it('gives an explicit format to the log, so the repository cannot run the signature checker', async () => {
    const shell = new RecordingShell();
    const tool = new GitLogTool(shell as unknown as ShellTool);

    await tool.call({ oneline: false }, context);

    const command = shell.commands[0] ?? [];
    expect(command).toContain('--format=medium');
    expect(command).not.toContain('--oneline');
  });
});
