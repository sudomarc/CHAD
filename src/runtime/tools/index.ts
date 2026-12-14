/**
 * Tool system exports.
 */

export * from './base.js';
export * from './filesystem.js';
export * from './shell.js';
export * from './git.js';

// ============================================================================
// Default Tool Registry Builder
// ============================================================================

import { ToolRegistry } from './base.js';
import {
  EditTool,
  GlobTool,
  GrepTool,
  ListTool,
  MultiEditTool,
  ReadTool,
  WriteTool,
} from './filesystem.js';
import { GitCommitTool, GitDiffTool, GitLogTool, GitPushTool, GitStatusTool } from './git.js';
import { DEFAULT_SANDBOX_POLICY, type SandboxPolicy, ShellTool } from './shell.js';

export function createDefaultToolRegistry(
  _workspaceRoot: string,
  sandboxPolicy: SandboxPolicy = DEFAULT_SANDBOX_POLICY
): ToolRegistry {
  const registry = new ToolRegistry();

  // Filesystem tools (read-only by default)
  registry.register(new ReadTool());
  registry.register(new ListTool());
  registry.register(new GlobTool());
  registry.register(new GrepTool());

  // Write tools (require permission)
  registry.register(new WriteTool());
  registry.register(new EditTool());
  registry.register(new MultiEditTool());

  // Shell tool (with sandbox)
  const shellTool = new ShellTool(sandboxPolicy);
  registry.register(shellTool);

  // Git tools (compose with shell)
  registry.register(new GitStatusTool(shellTool));
  registry.register(new GitDiffTool(shellTool));
  registry.register(new GitLogTool(shellTool));
  registry.register(new GitCommitTool(shellTool));
  registry.register(new GitPushTool(shellTool));

  return registry;
}
