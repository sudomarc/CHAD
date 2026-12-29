/**
 * Shell tool with sandbox integration (bwrap on Linux, sandbox-exec on macOS).
 */

import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { ToolCallId, ToolResult } from '../../domain/contracts.js';
import type { SandboxPolicy } from '../permissions/sandbox.js';
import { BaseTool, resolveCanonicalWithin } from './base.js';
import { killProcessTree } from './process-tree.js';

// ============================================================================
// Default Sandbox Policy (re-exported from permissions)
// ============================================================================

import { DEFAULT_SANDBOX_POLICY as PermissionsDefaultSandboxPolicy } from '../permissions/sandbox.js';

export const DEFAULT_SANDBOX_POLICY: SandboxPolicy = PermissionsDefaultSandboxPolicy;
export type { SandboxPolicy } from '../permissions/sandbox.js';

// ============================================================================
// Bounds
// ============================================================================

/**
 * The largest output that is kept, for stdout and for stderr.
 *
 * A command can print without end — a loop, a build that logs every
 * file. The output is kept in memory, and it goes to the model: it must
 * be bounded. The bytes that are not kept are counted, and the cut is
 * reported.
 */
export const MAX_COMMAND_OUTPUT_BYTES = 1024 * 1024;

/**
 * The time between the request of the stop and the force of it.
 *
 * A command that ignores `SIGTERM` is killed after this delay.
 */
export const TERMINATION_GRACE_MS = 2000;

/**
 * The inherited variables that hold a secret.
 *
 * A command inherits the environment of CHAD, and the keys of the
 * providers live there when they are not in the credential file. The
 * output of the command goes to the model: a command that prints its
 * environment would send the keys to the provider. The secret-shaped
 * variables are therefore not inherited. A variable the user wants a
 * command to have can still be given explicitly in `env`, where the
 * permission prompt shows it.
 */
const SECRET_ENV_NAME =
  /(^|_)(API_KEY|ACCESS_TOKEN|AUTH_TOKEN|TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|CREDENTIALS?)(_|$)/i;

/**
 * The supplied variables that change what a command executes.
 *
 * `LD_PRELOAD`, `NODE_OPTIONS` and their kin load code into the approved
 * command: the command the user approves would not be the command that
 * runs. They are refused in the `env` of a call.
 */
const EXECUTION_ENV_NAME =
  /^(LD_|DYLD_|NODE_OPTIONS$|BASH_ENV$|ENV$|PYTHONSTARTUP$|RUBYOPT$|PERL5OPT$|GIT_SSH_COMMAND$|GIT_EXTERNAL_DIFF$)/;

/** The environment of a command: the inherited one, without the secrets. */
function commandEnvironment(
  supplied: Record<string, string> | undefined
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!SECRET_ENV_NAME.test(name)) {
      env[name] = value;
    }
  }
  for (const [name, value] of Object.entries(supplied ?? {})) {
    if (EXECUTION_ENV_NAME.test(name)) {
      throw new Error(
        `Refusing the environment variable '${name}': it changes what the command executes.`
      );
    }
    env[name] = value;
  }
  return env;
}

/**
 * The output of a stream, bounded.
 *
 * The stream is always drained: a child that fills its pipe waits for
 * the reader, and a reader that stops reading makes the command hang.
 */
class BoundedOutput {
  private readonly chunks: Buffer[] = [];
  private kept = 0;
  private total = 0;
  private cut = false;

  constructor(private readonly limit: number) {}

  push(chunk: Buffer): void {
    this.total += chunk.length;
    if (this.kept >= this.limit) {
      this.cut = true;
      return;
    }

    const room = this.limit - this.kept;
    if (chunk.length > room) {
      this.chunks.push(chunk.subarray(0, room));
      this.kept = this.limit;
      this.cut = true;
      return;
    }

    this.chunks.push(chunk);
    this.kept += chunk.length;
  }

  /** The text that is kept. */
  text(): string {
    return Buffer.concat(this.chunks).toString('utf-8');
  }

  /** The number of bytes that the command produced. */
  get length(): number {
    return this.total;
  }

  /** Whether the output was cut. */
  get truncated(): boolean {
    return this.cut;
  }

  /** The note that says the output was cut. */
  get notice(): string {
    const lost = this.total - this.kept;
    return `\n...[output truncated: ${lost} bytes were not kept]`;
  }
}

// ============================================================================
// Shell Tool
// ============================================================================

const ShellSchema = z.object({
  command: z
    .array(z.string())
    .min(1)
    .describe('Command and arguments (array, never a shell string)'),
  cwd: z.string().optional().describe('Working directory (relative to workspace)'),
  env: z.record(z.string(), z.string()).optional().describe('Additional environment variables'),
  timeoutSeconds: z.number().int().positive().max(300).default(30).describe('Timeout in seconds'),
});

export class ShellTool extends BaseTool {
  private sandboxPolicy: SandboxPolicy;

  constructor(sandboxPolicy: SandboxPolicy = DEFAULT_SANDBOX_POLICY) {
    super({
      name: 'shell',
      description:
        'Execute a command after approval; it runs with the rights of the user unless a sandbox policy is enabled',
      inputSchema: ShellSchema,
      risk: 'execute',
      permission: 'ask',
      timeoutSeconds: 60,
    });
    this.sandboxPolicy = sandboxPolicy;
  }

  setSandboxPolicy(policy: SandboxPolicy): void {
    this.sandboxPolicy = policy;
  }

  protected async execute(
    args: z.infer<typeof ShellSchema>,
    context: { workspaceRoot: string; abortSignal: AbortSignal }
  ): Promise<ToolResult> {
    // The working directory is resolved through its symbolic links: a
    // directory of the workspace can point outside of it.
    const cwd = args.cwd
      ? await resolveCanonicalWithin(context.workspaceRoot, args.cwd)
      : await resolveCanonicalWithin(context.workspaceRoot);
    const [command, ...commandArgs] = args.command;
    if (!command) {
      throw new Error('Shell command must include an executable.');
    }

    // The command as the user asked for it: the report of the run names
    // the checks that ran, and the sandbox wrapper is not the check.
    const requested = args.command.join(' ');

    // Build bwrap command if sandbox enabled
    let fullCommand: string;
    let fullArgs: string[];

    if (this.sandboxPolicy.enabled && process.platform !== 'win32') {
      const bwrapArgs = this.buildBwrapArgs(cwd);
      fullCommand = 'bwrap';
      fullArgs = [...bwrapArgs, '--', command, ...commandArgs];
    } else {
      fullCommand = command;
      fullArgs = commandArgs;
    }

    const result = await this.runCommand(
      fullCommand,
      fullArgs,
      cwd,
      args.env as Record<string, string> | undefined,
      args.timeoutSeconds,
      context.abortSignal
    );

    // A command that never started did not run: it carries no command,
    // so the report of the run does not name it as a failed check.
    const neverStarted =
      result.error === 'Command cancelled' ||
      (result.error?.startsWith('Failed to start command:') ?? false);
    return neverStarted ? result : { ...result, command: requested };
  }

  private buildBwrapArgs(cwd: string): string[] {
    const args = [
      '--ro-bind',
      '/usr',
      '/usr',
      '--ro-bind',
      '/lib',
      '/lib',
      '--ro-bind',
      '/lib64',
      '/lib64',
      '--ro-bind',
      '/bin',
      '/bin',
      '--ro-bind',
      '/sbin',
      '/sbin',
      '--ro-bind',
      '/etc',
      '/etc',
      '--bind',
      cwd,
      cwd,
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--tmpfs',
      '/tmp',
      '--tmpfs',
      '/run',
      '--unshare-net',
      '--unshare-ipc',
      '--unshare-pid',
      '--unshare-user',
      '--unshare-uts',
      '--unshare-cgroup',
      '--die-with-parent',
    ];

    // Network policy
    if (!this.sandboxPolicy.network.allowAllUnixSockets) {
      args.push('--unshare-net');
    }

    // Filesystem allow read
    for (const path of this.sandboxPolicy.filesystem.allowRead) {
      args.push('--ro-bind', path, path);
    }

    // Filesystem allow write
    for (const path of this.sandboxPolicy.filesystem.allowWrite) {
      args.push('--bind', path, path);
    }

    return args;
  }

  private async runCommand(
    command: string,
    args: string[],
    cwd: string,
    env?: Record<string, string>,
    timeoutSeconds = 30,
    abortSignal?: AbortSignal
  ): Promise<ToolResult> {
    // The cancellation can happen while the working directory is resolved:
    // the command must not start then.
    if (abortSignal?.aborted) {
      return {
        toolCallId: '' as ToolCallId,
        name: this.spec.name,
        error: 'Command cancelled',
      };
    }

    return new Promise((resolve) => {
      const child = spawn(command, args, {
        cwd,
        env: commandEnvironment(env),
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const stdout = new BoundedOutput(MAX_COMMAND_OUTPUT_BYTES);
      const stderr = new BoundedOutput(MAX_COMMAND_OUTPUT_BYTES);

      let stopped = false;
      let forceId: NodeJS.Timeout | undefined;

      /**
       * Stop the command, and the processes it started.
       *
       * The children are killed first: a child that is still alive can
       * start another process, and the tree would grow while it is
       * being stopped.
       */
      const stop = () => {
        if (stopped) return;
        stopped = true;
        killProcessTree(child.pid, 'SIGTERM');
        // A command that ignores the signal is killed after the delay.
        forceId = setTimeout(() => {
          killProcessTree(child.pid, 'SIGKILL');
        }, TERMINATION_GRACE_MS);
        forceId.unref?.();
      };

      const timeoutId = setTimeout(() => {
        stop();
      }, timeoutSeconds * 1000);

      const abortHandler = () => {
        stop();
      };

      if (abortSignal) {
        abortSignal.addEventListener('abort', abortHandler);
      }

      child.stdout?.on('data', (data: Buffer) => {
        stdout.push(data);
      });

      child.stderr?.on('data', (data: Buffer) => {
        stderr.push(data);
      });

      const cleanup = () => {
        clearTimeout(timeoutId);
        if (forceId) clearTimeout(forceId);
        if (abortSignal) abortSignal.removeEventListener('abort', abortHandler);
      };

      child.on('error', (error) => {
        cleanup();
        resolve({
          toolCallId: '' as ToolCallId,
          name: this.spec.name,
          error: `Failed to start command: ${error.message}`,
        });
      });

      child.on('close', (code) => {
        cleanup();

        const out = stdout.text();
        const err = stderr.text();
        const truncated = stdout.truncated || stderr.truncated;
        const notice = truncated
          ? `${stdout.truncated ? stdout.notice : ''}${stderr.truncated ? stderr.notice : ''}`
          : '';

        if (stopped && code === null) {
          resolve({
            toolCallId: '' as ToolCallId,
            name: this.spec.name,
            error: 'Command timed out or was cancelled',
            output: `${out}${notice}`,
            outputLength: stdout.length,
            truncated,
          });
        } else if (code !== 0) {
          resolve({
            toolCallId: '' as ToolCallId,
            name: this.spec.name,
            error: `Command exited with code ${code}: ${err || out}`,
            output: out,
            exitCode: code ?? undefined,
            outputLength: stdout.length,
            truncated,
          });
        } else {
          resolve({
            toolCallId: '' as ToolCallId,
            name: this.spec.name,
            output: `${out}${notice}`,
            exitCode: code ?? undefined,
            outputLength: stdout.length,
            truncated,
          });
        }
      });
    });
  }
}
