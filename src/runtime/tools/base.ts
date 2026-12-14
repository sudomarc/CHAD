/**
 * Base tool implementation with workspace-boundary enforcement and Zod validation.
 */

import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { z } from 'zod';
import type { ToolCallId, ToolResult } from '../../domain/contracts.js';

// ============================================================================
// Tool Specification
// ============================================================================

export type ToolRisk = 'read' | 'write' | 'execute' | 'dangerous';
export type ToolPermission = 'read-only' | 'ask' | 'policy-authorized';

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodSchema;
  readonly risk: ToolRisk;
  readonly permission: ToolPermission;
  readonly timeoutSeconds: number;
}

// ============================================================================
// Workspace Escape Error
// ============================================================================

export class WorkspaceEscapeError extends Error {
  constructor(path: string) {
    super(`Path escapes workspace: ${path}`);
    this.name = 'WorkspaceEscapeError';
  }
}

// ============================================================================
// Path Resolution
// ============================================================================

/**
 * Resolve a path inside the workspace.
 *
 * The containment check compares path components, not string prefixes: a
 * prefix check would reject every descendant on Windows (`C:\repo\file` does
 * not start with `C:\repo/`) and would accept a sibling directory that shares
 * the prefix (`/repo-evil` against `/repo`).
 */
export function resolveWithin(workspace: string, ...parts: string[]): string {
  const root = resolve(workspace);
  const target = resolve(root, ...parts);

  if (!isInside(root, target)) {
    throw new WorkspaceEscapeError(target);
  }

  return target;
}

/**
 * Resolve a path inside the workspace and follow its symbolic links.
 *
 * The lexical check is not enough on its own: a symbolic link inside the
 * workspace can point outside of it, and the tool would then read or write a
 * file the user never opened. The target is therefore resolved with
 * `realpath` and compared with the canonical workspace. A file that does not
 * exist yet is checked through its parent directory, so a new file cannot be
 * created outside of the workspace either.
 */
export async function resolveCanonicalWithin(
  workspace: string,
  ...parts: string[]
): Promise<string> {
  const target = resolveWithin(workspace, ...parts);
  const root = await realpath(workspace);

  let canonical: string;
  try {
    canonical = await realpath(target);
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error;
    }

    // The target cannot be resolved: it is either a file that does not exist
    // yet, or a symbolic link that points to nothing. A dangling link is not
    // a new file: writing through it would create a file outside of the
    // workspace.
    if (await entryExists(target)) {
      throw new WorkspaceEscapeError(target);
    }

    // The file does not exist yet: its parent directory decides where the
    // file would be created.
    const parent = await realpath(dirname(target));
    if (!isInside(root, parent)) {
      throw new WorkspaceEscapeError(target);
    }
    return target;
  }

  if (!isInside(root, canonical)) {
    throw new WorkspaceEscapeError(target);
  }

  return canonical;
}

/**
 * Whether a path names a file that holds a secret.
 *
 * The read-only policy lets the model read the files of the workspace without
 * a confirmation. A file that usually holds a secret — an environment file, a
 * private key, a registry token — must not reach the model context: it is
 * refused instead of being read.
 */
export function isSecretPath(path: string): boolean {
  const name = basename(path).toLowerCase();

  if (name === '.env' || name.startsWith('.env.')) {
    return true;
  }
  if (/\.(pem|key|p12|pfx|jks|keystore)$/.test(name)) {
    return true;
  }
  if (/^id_(rsa|dsa|ecdsa|ed25519)$/.test(name)) {
    return true;
  }
  if (
    ['.npmrc', '.pypirc', '.netrc', '.htpasswd', 'credentials.json', 'secrets.json'].includes(name)
  ) {
    return true;
  }
  return false;
}

/** Whether a path is the root itself or one of its descendants. */
function isInside(root: string, candidate: string): boolean {
  const relativePath = relative(root, candidate);

  if (relativePath === '') {
    return true;
  }

  return !(
    relativePath === '..' ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  );
}

/** Whether an error means "the file does not exist". */
export function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT'
  );
}

/**
 * Whether the entry of a path exists, without following its symbolic link.
 *
 * A dangling symbolic link has an entry: it is not a file that can be
 * created.
 */
async function entryExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissingFileError(error)) {
      return false;
    }
    throw error;
  }
}

// ============================================================================
// Tool Protocol
// ============================================================================

export interface ToolContext {
  readonly workspaceRoot: string;
  readonly sessionId?: string;
  readonly abortSignal: AbortSignal;
  /**
   * Identifier of the model tool call being executed.
   *
   * Tools cannot know their own call id, so the runtime stamps every result
   * with this value. Without it a tool result cannot be correlated with the
   * call that produced it.
   */
  readonly toolCallId?: ToolCallId;
}

export interface Tool {
  readonly spec: ToolSpec;
  call(args: unknown, context: ToolContext): Promise<ToolResult>;
}

// ============================================================================
// Base Tool Class
// ============================================================================

export abstract class BaseTool implements Tool {
  readonly spec: ToolSpec;

  constructor(spec: ToolSpec) {
    this.spec = spec;
  }

  async call(args: unknown, context: ToolContext): Promise<ToolResult> {
    // The call id is supplied by the runtime: a tool only knows the id of the
    // request that invoked it through its context.
    const toolCallId = context.toolCallId ?? ('' as ToolCallId);

    // Validate arguments
    const parseResult = this.spec.inputSchema.safeParse(args);
    if (!parseResult.success) {
      const errors = parseResult.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      return {
        toolCallId,
        name: this.spec.name,
        error: `Validation failed: ${errors}`,
      };
    }

    try {
      const result = await this.execute(parseResult.data, context);
      return { ...result, toolCallId };
    } catch (error) {
      if (error instanceof WorkspaceEscapeError) {
        return {
          toolCallId,
          name: this.spec.name,
          error: error.message,
        };
      }
      return {
        toolCallId,
        name: this.spec.name,
        error: `${this.spec.name} failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  protected abstract execute(args: unknown, context: ToolContext): Promise<ToolResult>;
}

// ============================================================================
// Tool Registry
// ============================================================================

export interface ToolSchema {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export class ToolRegistry {
  private tools = new Map<string, Tool>();

  register(tool: Tool): void {
    if (this.tools.has(tool.spec.name)) {
      throw new Error(`Tool already registered: ${tool.spec.name}`);
    }
    this.tools.set(tool.spec.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  schemas(): readonly ToolSchema[] {
    return Array.from(this.tools.values()).map((tool) => ({
      name: tool.spec.name,
      description: tool.spec.description,
      inputSchema: this.zodToJsonSchema(tool.spec.inputSchema),
    }));
  }

  names(): readonly string[] {
    return Array.from(this.tools.keys());
  }

  private zodToJsonSchema(schema: z.ZodSchema): Record<string, unknown> {
    try {
      // For Zod v4, use toJSONSchema if available
      if (typeof (schema as any).toJSONSchema === 'function') {
        return (schema as any).toJSONSchema();
      }
      // Fallback for older versions or basic schemas
      return { type: 'object', properties: {} };
    } catch {
      return { type: 'object', properties: {} };
    }
  }
}
