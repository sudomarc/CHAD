/**
 * Base tool implementation with workspace-boundary enforcement and Zod validation.
 */

import { z } from 'zod';
import type { ToolResult, ToolCallId } from '../../domain/contracts.js';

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

export function resolveWithin(workspace: string, ...parts: string[]): string {
  const root = resolve(workspace);
  const target = resolve(root, ...parts);
  if (!target.startsWith(root + '/') && target !== root) {
    throw new WorkspaceEscapeError(target);
  }
  return target;
}

import { resolve } from 'node:path';

// ============================================================================
// Tool Protocol
// ============================================================================

export interface ToolContext {
  readonly workspaceRoot: string;
  readonly sessionId?: string;
  readonly abortSignal: AbortSignal;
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
    // Validate arguments
    const parseResult = this.spec.inputSchema.safeParse(args);
    if (!parseResult.success) {
      const errors = parseResult.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ');
      return {
        toolCallId: '' as ToolCallId,
        name: this.spec.name,
        error: `Validation failed: ${errors}`,
      };
    }

    try {
      return await this.execute(parseResult.data, context);
    } catch (error) {
      if (error instanceof WorkspaceEscapeError) {
        return {
          toolCallId: '' as ToolCallId,
          name: this.spec.name,
          error: error.message,
        };
      }
      return {
        toolCallId: '' as ToolCallId,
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
    return Array.from(this.tools.values()).map(tool => ({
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
      // Use Zod's built-in JSON schema conversion (Zod v3)
      // For Zod v4, we'd use z.toJSONSchema()
      return (schema as any)._def?.typeName === 'ZodObject'
        ? this.objectToJsonSchema(schema as z.ZodObject<any>)
        : { type: 'object', properties: {} };
    } catch {
      return { type: 'object', properties: {} };
    }
  }

  private objectToJsonSchema(obj: z.ZodObject<any>): Record<string, unknown> {
    const shape = obj.shape;
    const properties: Record<string, unknown> = {};
    const required: string[] = [];

    for (const [key, value] of Object.entries(shape)) {
      const zodType = value as z.ZodTypeAny;
      properties[key] = this.zodTypeToJsonSchema(zodType);
      if (!zodType.isOptional()) {
        required.push(key);
      }
    }

    return {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    };
  }

  private zodTypeToJsonSchema(type: z.ZodTypeAny): Record<string, unknown> {
    const def = type._def;
    switch (def.typeName) {
      case 'ZodString':
        return { type: 'string' };
      case 'ZodNumber':
        return { type: 'number' };
      case 'ZodBoolean':
        return { type: 'boolean' };
      case 'ZodArray':
        return { type: 'array', items: this.zodTypeToJsonSchema(def.type) };
      case 'ZodObject':
        return this.objectToJsonSchema(def.shape());
      case 'ZodOptional':
        return this.zodTypeToJsonSchema(def.innerType);
      case 'ZodNullable':
        return { ...this.zodTypeToJsonSchema(def.innerType), nullable: true };
      default:
        return { type: 'string' };
    }
  }
}