/**
 * Git tools: status, diff, log, commit, push.
 */

import { z } from 'zod';
import type { ToolCallId, ToolResult } from '../../domain/contracts.js';
import { BaseTool, isSecretPath } from './base.js';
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

/**
 * The paths that are excluded from a diff.
 *
 * A tracked `.env` with local changes appears in the patch of `git diff`.
 * The read-only tools are allowed without a prompt, so the files that hold a
 * secret are excluded from the patch: their content would end up in the
 * context of the model.
 */
const PROTECTED_PATHS = [
  '.env',
  '.env.*',
  '*.env',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  '*.jks',
  '*.keystore',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.htpasswd',
  '.envrc',
  '.git-credentials',
  '.pgpass',
  'credentials',
  'credentials.json',
  'secrets.json',
  'auth.json',
];

/**
 * Whether a name is a plain remote or branch name.
 *
 * The name reaches `git push` as an argument: a name that starts with a
 * dash is read as an option (`--all`, `--mirror`), and a branch that
 * holds a colon is a refspec (`:main` deletes the remote branch,
 * `+HEAD:main` force-pushes). Only a plain name is accepted, so the
 * push the user approves is the push that runs.
 */
function isPlainGitName(name: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name) &&
    !name.includes('..') &&
    !name.includes('//') &&
    !name.endsWith('/') &&
    !name.endsWith('.lock')
  );
}

/**
 * The pathspecs that exclude the protected files from a patch.
 *
 * The patterns are relative to the root of the repository. A path without a
 * wildcard only matches the file of the root, and the recursive form does
 * not match the root itself: both forms are therefore given for every
 * pattern, so a protected file is excluded at any depth.
 */
const EXCLUDE_PATHS = PROTECTED_PATHS.flatMap((path) => [
  `:(exclude,top)${path}`,
  `:(exclude,top)**/${path}`,
]);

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
    // A protected file is never patched: its content would be sent to the
    // model.
    if (args.file && isSecretPath(args.file)) {
      return {
        toolCallId: '' as ToolCallId,
        name: this.spec.name,
        error: `Refusing to show the diff of '${args.file}': the file may hold secrets.`,
      };
    }

    const cmd = ['git', ...SAFE_GIT_CONFIG, 'diff', '--no-ext-diff', '--no-textconv'];
    if (args.staged) cmd.push('--staged');
    // The paths are relative to the root of the repository: the diff shows
    // the file that is asked for, or the whole repository, and the protected
    // files are excluded from it.
    cmd.push('--', args.file ? `:(top)${args.file}` : ':(top)**', ...EXCLUDE_PATHS);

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
      // Staging everything must not stage the files that hold a secret:
      // the user approves "add all", not the list of files, and a `.env`
      // that is not ignored would be committed and pushed. The protected
      // paths are excluded, like they are from a diff.
      const addResult = await this.shell.call(
        {
          command: ['git', 'add', '-A', '--', ':(top)**', ...EXCLUDE_PATHS],
          cwd: args.path,
          timeoutSeconds: 10,
        },
        context
      );
      if (addResult.error) {
        return { ...addResult, name: this.spec.name, error: `git add failed: ${addResult.error}` };
      }
    } else if (args.files && args.files.length > 0) {
      // A file that holds a secret is never staged, even when it is named:
      // committing it would publish it at the next push.
      const secret = args.files.find((file) => isSecretPath(file));
      if (secret) {
        return {
          toolCallId: '' as ToolCallId,
          name: this.spec.name,
          error: `Refusing to stage '${secret}': the file may hold secrets.`,
        };
      }
      // `--` ends the options: a file named `-f` is a path, not a flag
      // that would force-add an ignored secret.
      const addResult = await this.shell.call(
        { command: ['git', 'add', '--', ...args.files], cwd: args.path, timeoutSeconds: 10 },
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
    if (!isPlainGitName(args.remote) || (args.branch && !isPlainGitName(args.branch))) {
      return {
        toolCallId: '' as ToolCallId,
        name: this.spec.name,
        error:
          'Refusing to push: the remote and the branch must be plain names, ' +
          'not options or refspecs.',
      };
    }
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
