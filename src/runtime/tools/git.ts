/**
 * Git tools: status, diff, log, commit, push.
 */

import { z } from 'zod';
import type { ToolResult } from '../../domain/contracts.js';
import { BaseTool } from './base.js';
import type { ShellTool } from './shell.js';

/**
 * Git configuration that disables command-executing features.
 *
 * `core.fsmonitor` runs a program during `git status`, `diff.external` and
 * the textconv filters run a program during `git diff`, and
 * `log.showSignature` starts a signature checker during `git log`. The
 * read-only tools are allowed without a prompt, so those features are
 * switched off: a repository configuration must not be able to execute code
 * through a read-only tool.
 */
const SAFE_GIT_CONFIG = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.untrackedCache=false',
  '-c',
  'diff.external=',
  '-c',
  'diff.noprefix=false',
  '-c',
  'log.showSignature=false',
];

// ============================================================================
// Git Status Tool
// ============================================================================

const GitStatusSchema = z.object({
  path: z.string().default('.').describe('Repository path (relative to workspace)'),
});

export class GitStatusTool extends BaseTool {
  private shell: ShellTool;

  constructor(shell: ShellTool) {
    super({
      name: 'git_status',
      description: 'Show git status',
      inputSchema: GitStatusSchema,
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 10,
    });
    this.shell = shell;
  }

  protected async execute(
    args: z.infer<typeof GitStatusSchema>,
    context: { workspaceRoot: string; abortSignal: AbortSignal }
  ): Promise<ToolResult> {
    const result = await this.shell.call(
      {
        command: ['git', ...SAFE_GIT_CONFIG, 'status', '--porcelain'],
        cwd: args.path,
        timeoutSeconds: this.spec.timeoutSeconds,
      },
      context
    );
    return { ...result, name: this.spec.name };
  }
}

// ============================================================================
// Git Diff Tool
// ============================================================================

const GitDiffSchema = z.object({
  path: z.string().default('.').describe('Repository path (relative to workspace)'),
  staged: z.boolean().default(false).describe('Show staged changes'),
  file: z.string().optional().describe('Specific file to diff'),
});

export class GitDiffTool extends BaseTool {
  private shell: ShellTool;

  constructor(shell: ShellTool) {
    super({
      name: 'git_diff',
      description: 'Show git diff',
      inputSchema: GitDiffSchema,
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 10,
    });
    this.shell = shell;
  }

  protected async execute(
    args: z.infer<typeof GitDiffSchema>,
    context: { workspaceRoot: string; abortSignal: AbortSignal }
  ): Promise<ToolResult> {
    const cmd = ['git', ...SAFE_GIT_CONFIG, 'diff', '--no-ext-diff', '--no-textconv'];
    if (args.staged) cmd.push('--staged');
    if (args.file) cmd.push('--', args.file);

    const result = await this.shell.call(
      { command: cmd, cwd: args.path, timeoutSeconds: this.spec.timeoutSeconds },
      context
    );
    return { ...result, name: this.spec.name };
  }
}

// ============================================================================
// Git Log Tool
// ============================================================================

const GitLogSchema = z.object({
  path: z.string().default('.').describe('Repository path (relative to workspace)'),
  maxCount: z.number().int().positive().default(10).describe('Maximum number of commits'),
  oneline: z.boolean().default(true).describe('Use oneline format'),
  file: z.string().optional().describe('Specific file to log'),
});

export class GitLogTool extends BaseTool {
  private shell: ShellTool;

  constructor(shell: ShellTool) {
    super({
      name: 'git_log',
      description: 'Show git log',
      inputSchema: GitLogSchema,
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 10,
    });
    this.shell = shell;
  }

  protected async execute(
    args: z.infer<typeof GitLogSchema>,
    context: { workspaceRoot: string; abortSignal: AbortSignal }
  ): Promise<ToolResult> {
    const cmd = ['git', ...SAFE_GIT_CONFIG, 'log'];
    // The format is always given: the `format.pretty` of the repository can
    // contain a `%G?` or a `%GG` placeholder, which runs the signature
    // checker of the user.
    if (args.oneline) {
      cmd.push('--format=oneline', '--abbrev-commit');
    } else {
      cmd.push('--format=medium');
    }
    cmd.push(`-n${args.maxCount}`);
    if (args.file) cmd.push('--', args.file);

    const result = await this.shell.call(
      { command: cmd, cwd: args.path, timeoutSeconds: this.spec.timeoutSeconds },
      context
    );
    return { ...result, name: this.spec.name };
  }
}

// ============================================================================
// Git Commit Tool
// ============================================================================

const GitCommitSchema = z.object({
  path: z.string().default('.').describe('Repository path (relative to workspace)'),
  message: z.string().describe('Commit message'),
  addAll: z.boolean().default(false).describe('Stage all changes before commit'),
  files: z.array(z.string()).optional().describe('Specific files to stage'),
});

export class GitCommitTool extends BaseTool {
  private shell: ShellTool;

  constructor(shell: ShellTool) {
    super({
      name: 'git_commit',
      description: 'Create a git commit',
      inputSchema: GitCommitSchema,
      risk: 'write',
      permission: 'ask',
      timeoutSeconds: 15,
    });
    this.shell = shell;
  }

  protected async execute(
    args: z.infer<typeof GitCommitSchema>,
    context: { workspaceRoot: string; abortSignal: AbortSignal }
  ): Promise<ToolResult> {
    if (args.addAll) {
      const addResult = await this.shell.call(
        { command: ['git', 'add', '-A'], cwd: args.path, timeoutSeconds: 10 },
        context
      );
      if (addResult.error) {
        return { ...addResult, name: this.spec.name, error: `git add failed: ${addResult.error}` };
      }
    } else if (args.files && args.files.length > 0) {
      const addResult = await this.shell.call(
        { command: ['git', 'add', ...args.files], cwd: args.path, timeoutSeconds: 10 },
        context
      );
      if (addResult.error) {
        return { ...addResult, name: this.spec.name, error: `git add failed: ${addResult.error}` };
      }
    }

    const commitResult = await this.shell.call(
      { command: ['git', 'commit', '-m', args.message], cwd: args.path, timeoutSeconds: 10 },
      context
    );
    return { ...commitResult, name: this.spec.name };
  }
}

// ============================================================================
// Git Push Tool
// ============================================================================

const GitPushSchema = z.object({
  path: z.string().default('.').describe('Repository path (relative to workspace)'),
  remote: z.string().default('origin').describe('Remote name'),
  branch: z.string().optional().describe('Branch name (default: current)'),
  force: z.boolean().default(false).describe('Force push'),
  setUpstream: z.boolean().default(false).describe('Set upstream tracking'),
});

export class GitPushTool extends BaseTool {
  private shell: ShellTool;

  constructor(shell: ShellTool) {
    super({
      name: 'git_push',
      description: 'Push git commits to remote',
      inputSchema: GitPushSchema,
      risk: 'execute',
      permission: 'ask',
      timeoutSeconds: 60,
    });
    this.shell = shell;
  }

  protected async execute(
    args: z.infer<typeof GitPushSchema>,
    context: { workspaceRoot: string; abortSignal: AbortSignal }
  ): Promise<ToolResult> {
    const cmd = ['git', 'push'];
    if (args.force) cmd.push('--force');
    if (args.setUpstream) cmd.push('--set-upstream');
    cmd.push(args.remote);
    if (args.branch) cmd.push(args.branch);

    const result = await this.shell.call(
      { command: cmd, cwd: args.path, timeoutSeconds: this.spec.timeoutSeconds },
      context
    );
    return { ...result, name: this.spec.name };
  }
}
