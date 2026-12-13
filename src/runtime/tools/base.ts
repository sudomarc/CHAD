/**
 * Base tool implementation with workspace-boundary enforcement and Zod validation.
 */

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
  const relativePath = relative(root, target);

  // The workspace itself is allowed; anything outside it is not.
  if (relativePath === '') {
    return target;
  }

  if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new WorkspaceEscapeError(target);
  }

  return target;
}

import { isAbsolute, relative, resolve, sep } from 'node:path';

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
