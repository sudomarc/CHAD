/**
 * Tool safeguards: workspace containment and the git command hardening.
 */

import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '../src/domain/contracts.js';
import { WorkspaceEscapeError, resolveWithin } from '../src/runtime/tools/base.js';
import { GlobTool, GrepTool, ReadTool, WriteTool } from '../src/runtime/tools/filesystem.js';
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
    // The name is not hidden: the search would find the file without the
    // filter of the protected names.
    await writeFile(join(workspace, 'credentials.json'), 'API_KEY=super-secret\n', 'utf-8');
    await writeFile(join(workspace, 'note.txt'), 'API_KEY=super-secret\n', 'utf-8');
    const tool = new GrepTool();

    const result = await tool.call({ pattern: 'super-secret' }, toolContext());

    // The ordinary file is found, the protected one is not.
    expect(result.output).toContain('note.txt');
    expect(result.output).not.toContain('credentials.json');
  });

  it('does not search a file that a link points to outside the workspace', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'chad-outside-'));
    try {
      await writeFile(join(outside, 'private.txt'), 'private-content\n', 'utf-8');
      await symlink(join(outside, 'private.txt'), join(workspace, 'alias.txt'));

      const tool = new GrepTool();
      const result = await tool.call({ pattern: 'private-content' }, toolContext());

      expect(result.output).toBe('(no matches)');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('does not search a file that a link points to a secret of the workspace', async () => {
    await writeFile(join(workspace, '.env'), 'API_KEY=super-secret\n', 'utf-8');
    await symlink(join(workspace, '.env'), join(workspace, 'alias.txt'));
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

  it('does not start a command that was cancelled before it ran', async () => {
    const marker = join(workspace, 'started.txt');
    const controller = new AbortController();
    controller.abort();

    const tool = new ShellTool();
    const result = await tool.call(
      { command: ['touch', marker] },
      { workspaceRoot: workspace, abortSignal: controller.signal }
    );

    expect(result.error).toMatch(/cancelled/i);
    // The process must not have started.
    await expect(stat(marker)).rejects.toThrow();
  });

  it('refuses to write through a link that points to nothing', async () => {
    // A dangling link is not a new file: writing through it would create a
    // file outside of the workspace.
    const outside = await mkdtemp(join(tmpdir(), 'chad-outside-'));
    try {
      await symlink(join(outside, 'missing.txt'), join(workspace, 'dangling'));

      const tool = new WriteTool();
      const result = await tool.call(
        { path: 'dangling', content: 'written outside' },
        toolContext()
      );

      expect(result.error).toMatch(/escapes workspace/i);
      await expect(stat(join(outside, 'missing.txt'))).rejects.toThrow();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses a glob pattern that leaves the workspace', async () => {
    const tool = new GlobTool();

    const parent = await tool.call({ pattern: '../**/*.ts' }, toolContext());
    expect(parent.error).toMatch(/inside the workspace/i);

    const absolute = await tool.call({ pattern: '/etc/*.conf' }, toolContext());
    expect(absolute.error).toMatch(/inside the workspace/i);
  });

  it('finds the files of the workspace with an ordinary pattern', async () => {
    await writeFile(join(workspace, 'main.ts'), 'export const a = 1;\n', 'utf-8');
    const tool = new GlobTool();

    const result = await tool.call({ pattern: '**/*.ts' }, toolContext());

    expect(result.output).toContain('main.ts');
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

  it('excludes the protected files from the diff', async () => {
    const shell = new RecordingShell();
    const tool = new GitDiffTool(shell as unknown as ShellTool);

    await tool.call({}, context);

    const command = shell.commands[0] ?? [];
    expect(command).toContain(':(exclude,top).env');
    expect(command).toContain(':(exclude,top)**/.env');
    expect(command).toContain(':(exclude,top)**/credentials.json');
    expect(command).toContain(':(exclude,top)**/*.pem');
    // The diff shows the whole repository, and not only the directory of
    // the tool.
    expect(command).toContain(':(top)**');
  });

  it('shows only the file that is asked for', async () => {
    const shell = new RecordingShell();
    const tool = new GitDiffTool(shell as unknown as ShellTool);

    await tool.call({ file: 'src/index.ts' }, context);

    const command = shell.commands[0] ?? [];
    expect(command).toContain(':(top)src/index.ts');
    // The whole repository is not shown: the paths are combined with a
    // logical "or".
    expect(command).not.toContain(':(top)**');
  });

  it('refuses to show the diff of a protected file', async () => {
    const shell = new RecordingShell();
    const tool = new GitDiffTool(shell as unknown as ShellTool);

    const result = await tool.call({ file: '.env' }, context);

    expect(result.error).toMatch(/secret/i);
    expect(shell.commands).toHaveLength(0);
  });

  it('keeps the content of a protected file out of a real patch', async () => {
    // The pathspecs are checked against a real repository: a file of secret
    // that is tracked must not appear in the patch, at any depth.
    const repository = await mkdtemp(join(tmpdir(), 'chad-git-'));
    const shell = new ShellTool();
    const tool = new GitDiffTool(shell);

    try {
      await mkdir(join(repository, 'nested'), { recursive: true });
      await writeFile(join(repository, '.env'), 'API_KEY=old\n', 'utf-8');
      await writeFile(join(repository, 'nested', 'credentials.json'), '{"key":"old"}\n', 'utf-8');
      await writeFile(join(repository, 'main.ts'), 'export const a = 1;\n', 'utf-8');

      await shell.call(
        {
          command: ['git', 'init', '-q', '.'],
          cwd: repository,
          timeoutSeconds: 10,
        },
        { workspaceRoot: repository, abortSignal: new AbortController().signal }
      );
      await shell.call(
        {
          command: ['git', 'add', '-A'],
          cwd: repository,
          timeoutSeconds: 10,
        },
        { workspaceRoot: repository, abortSignal: new AbortController().signal }
      );
      await shell.call(
        {
          command: [
            'git',
            '-c',
            'user.email=chad@example.invalid',
            '-c',
            'user.name=chad',
            'commit',
            '-qm',
            'initial',
          ],
          cwd: repository,
          timeoutSeconds: 10,
        },
        { workspaceRoot: repository, abortSignal: new AbortController().signal }
      );

      await writeFile(join(repository, '.env'), 'API_KEY=new\n', 'utf-8');
      await writeFile(join(repository, 'nested', 'credentials.json'), '{"key":"new"}\n', 'utf-8');
      await writeFile(join(repository, 'main.ts'), 'export const a = 2;\n', 'utf-8');

      const result = await tool.call(
        { path: repository },
        { workspaceRoot: repository, abortSignal: new AbortController().signal }
      );

      expect(result.error).toBeUndefined();
      expect(result.output).toContain('main.ts');
      expect(result.output).not.toContain('API_KEY');
      expect(result.output).not.toContain('credentials.json');
    } finally {
      await rm(repository, { recursive: true, force: true });
    }
  });
});
