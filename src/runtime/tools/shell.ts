/**
 * Shell tool with sandbox integration (bwrap on Linux, sandbox-exec on macOS).
 */

import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { ToolCallId, ToolResult } from '../../domain/contracts.js';
import type { SandboxPolicy } from '../permissions/sandbox.js';
import { BaseTool, resolveCanonicalWithin } from './base.js';

// ============================================================================
// Default Sandbox Policy (re-exported from permissions)
// ============================================================================

import { DEFAULT_SANDBOX_POLICY as PermissionsDefaultSandboxPolicy } from '../permissions/sandbox.js';

export const DEFAULT_SANDBOX_POLICY: SandboxPolicy = PermissionsDefaultSandboxPolicy;
export type { SandboxPolicy } from '../permissions/sandbox.js';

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
      description: 'Execute a command in the sandbox',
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

    return await this.runCommand(
      fullCommand,
      fullArgs,
      cwd,
      args.env as Record<string, string> | undefined,
      args.timeoutSeconds,
      context.abortSignal
    );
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
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let killed = false;

      const timeoutId = setTimeout(() => {
        killed = true;
        child.kill('SIGKILL');
      }, timeoutSeconds * 1000);

      const abortHandler = () => {
        if (!killed) {
          killed = true;
          child.kill('SIGTERM');
        }
      };

      if (abortSignal) {
        abortSignal.addEventListener('abort', abortHandler);
      }

      child.stdout?.on('data', (data) => {
        stdout += data.toString();
      });

      child.stderr?.on('data', (data) => {
        stderr += data.toString();
      });

      child.on('error', (error) => {
        clearTimeout(timeoutId);
        if (abortSignal) abortSignal.removeEventListener('abort', abortHandler);
        resolve({
          toolCallId: '' as ToolCallId,
          name: this.spec.name,
          error: `Failed to start command: ${error.message}`,
        });
      });

      child.on('close', (code) => {
        clearTimeout(timeoutId);
        if (abortSignal) abortSignal.removeEventListener('abort', abortHandler);

        if (killed && code === null) {
          resolve({
            toolCallId: '' as ToolCallId,
            name: this.spec.name,
            error: 'Command timed out or was cancelled',
            output: stdout || stderr,
          });
        } else if (code !== 0) {
          resolve({
            toolCallId: '' as ToolCallId,
            name: this.spec.name,
            error: `Command exited with code ${code}: ${stderr || stdout}`,
            output: stdout,
          });
        } else {
          resolve({
            toolCallId: '' as ToolCallId,
            name: this.spec.name,
            output: stdout,
          });
        }
      });
    });
  }
}
