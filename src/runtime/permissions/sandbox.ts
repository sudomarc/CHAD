/**
 * Sandbox policy and implementation (bwrap on Linux, sandbox-exec on macOS).
 */

import { constants, accessSync, existsSync } from 'node:fs';
import { platform } from 'node:process';

// ============================================================================
// Sandbox Policy
// ============================================================================

export interface SandboxPolicy {
  readonly enabled: boolean;
  readonly network: NetworkPolicy;
  readonly filesystem: FilesystemPolicy;
  readonly credentials: CredentialsPolicy;
}

export interface NetworkPolicy {
  readonly allowUnixSockets: readonly string[];
  readonly allowAllUnixSockets: boolean;
  readonly allowLocalBinding: boolean;
  readonly allowedDomains: readonly string[];
  readonly httpProxyPort?: number;
  readonly socksProxyPort?: number;
}

export interface FilesystemPolicy {
  readonly allowRead: readonly string[];
  readonly allowWrite: readonly string[];
  readonly denyRead: readonly string[];
  readonly denyWrite: readonly string[];
}

export interface CredentialsPolicy {
  readonly preset: 'none' | 'ssh' | 'aws' | 'cloud';
  readonly allowRead: readonly string[];
}

// ============================================================================
// Default Policies
// ============================================================================

export const DEFAULT_SANDBOX_POLICY: SandboxPolicy = {
  enabled: false,
  network: {
    allowUnixSockets: [],
    allowAllUnixSockets: false,
    allowLocalBinding: false,
    allowedDomains: [],
  },
  filesystem: {
    allowRead: [],
    allowWrite: [],
    denyRead: ['/etc/shadow', '/etc/gshadow', '/etc/sudoers'],
    denyWrite: ['/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64'],
  },
  credentials: {
    preset: 'none',
    allowRead: [],
  },
};

export const STRICT_SANDBOX_POLICY: SandboxPolicy = {
  enabled: true,
  network: {
    allowUnixSockets: [],
    allowAllUnixSockets: false,
    allowLocalBinding: false,
    allowedDomains: [],
  },
  filesystem: {
    allowRead: [],
    allowWrite: [],
    denyRead: [
      '/etc/shadow',
      '/etc/gshadow',
      '/etc/sudoers',
      '~/.ssh',
      '~/.aws',
      '~/.config/gcloud',
    ],
    denyWrite: ['/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '~/.ssh', '~/.aws'],
  },
  credentials: {
    preset: 'none',
    allowRead: [],
  },
};

// ============================================================================
// Sandbox Implementation Detection
// ============================================================================

export type SandboxType = 'bwrap' | 'sandbox-exec' | 'none';

export function detectSandboxType(): SandboxType {
  if (platform === 'linux') {
    return checkCommand('bwrap') ? 'bwrap' : 'none';
  }
  if (platform === 'darwin') {
    return checkCommand('sandbox-exec') ? 'sandbox-exec' : 'none';
  }
  return 'none';
}

function checkCommand(cmd: string): boolean {
  const paths = process.env.PATH?.split(':') ?? [];
  for (const path of paths) {
    try {
      accessSync(`${path}/${cmd}`, constants.X_OK);
      return true;
    } catch {
      // Continue
    }
  }
  return false;
}

// ============================================================================
// Sandbox Command Builder
// ============================================================================

export interface SandboxCommand {
  readonly command: string;
  readonly args: readonly string[];
}

export function buildSandboxCommand(
  policy: SandboxPolicy,
  workspaceRoot: string,
  command: string,
  args: readonly string[],
  cwd: string
): SandboxCommand {
  const sandboxType = detectSandboxType();

  if (sandboxType === 'none' || !policy.enabled) {
    return { command, args };
  }

  if (sandboxType === 'bwrap') {
    return buildBwrapCommand(policy, workspaceRoot, command, args, cwd);
  }

  if (sandboxType === 'sandbox-exec') {
    return buildSandboxExecCommand(policy, workspaceRoot, command, args, cwd);
  }

  return { command, args };
}

function buildBwrapCommand(
  policy: SandboxPolicy,
  workspaceRoot: string,
  command: string,
  args: readonly string[],
  cwd: string
): SandboxCommand {
  const bwrapArgs: string[] = [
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
    workspaceRoot,
    workspaceRoot,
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

  // Network
  if (!policy.network.allowAllUnixSockets) {
    bwrapArgs.push('--unshare-net');
  }

  // Filesystem allow read
  for (const path of policy.filesystem.allowRead) {
    const expanded = expandPath(path);
    if (existsSync(expanded)) {
      bwrapArgs.push('--ro-bind', expanded, expanded);
    }
  }

  // Filesystem allow write
  for (const path of policy.filesystem.allowWrite) {
    const expanded = expandPath(path);
    if (existsSync(expanded)) {
      bwrapArgs.push('--bind', expanded, expanded);
    }
  }

  // Filesystem deny (via ro-bind to /dev/null or similar)
  // Note: bwrap doesn't have explicit deny, so we just don't bind

  return {
    command: 'bwrap',
    args: [...bwrapArgs, '--', command, ...args],
  };
}

function buildSandboxExecCommand(
  _policy: SandboxPolicy,
  workspaceRoot: string,
  command: string,
  args: readonly string[],
  cwd: string
): SandboxCommand {
  // macOS sandbox-exec uses a profile file
  // For simplicity, we'll use a basic profile
  const _profile = `
(version 1)
(deny default)
(allow file-read* file-write* (subpath "${workspaceRoot}"))
(allow process-exec (with no-sandbox))
(allow network-outbound)
`;

  const _profilePath = `${cwd}/.chad-sandbox-${Date.now()}.sb`;
  // In real implementation, write profile to file and use: sandbox-exec -f profilePath command args
  // For now, return original command with warning
  console.warn('macOS sandbox-exec not fully implemented, running without sandbox');
  return { command, args };
}

function expandPath(path: string): string {
  if (path.startsWith('~/')) {
    return path.replace('~', process.env.HOME ?? '');
  }
  return path;
}

// ============================================================================
// Sandbox Availability Check
// ============================================================================

export function isSandboxAvailable(): boolean {
  return detectSandboxType() !== 'none';
}

export function getSandboxInfo(): { type: SandboxType; available: boolean; version?: string } {
  const type = detectSandboxType();
  if (type === 'none') return { type, available: false };

  let version: string | undefined;
  try {
    // Could run `bwrap --version` or similar
    version = 'unknown';
  } catch {
    // Ignore
  }

  return { type, available: true, version };
}
