/**
 * Filesystem tools: Read, Write, Edit, MultiEdit, List, Glob, Grep.
 */

import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { glob } from 'glob';
import { z } from 'zod';
import type { ToolCallId, ToolResult } from '../../domain/contracts.js';
import { BaseTool, isSecretPath, resolveCanonicalWithin } from './base.js';

// ============================================================================
// Read Tool
// ============================================================================

const ReadSchema = z.object({
  path: z.string().describe('Path to the file, relative to the workspace'),
  offset: z.number().int().nonnegative().optional().describe('Line offset to start reading from'),
  limit: z.number().int().positive().optional().describe('Maximum number of lines to read'),
});

export class ReadTool extends BaseTool {
  constructor() {
    super({
      name: 'read',
      description: 'Read a file within the workspace',
      inputSchema: ReadSchema,
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 10,
    });
  }

  protected async execute(
    args: z.infer<typeof ReadSchema>,
    context: { workspaceRoot: string }
  ): Promise<ToolResult> {
    // A file that holds a secret is refused: its content would be sent to
    // the model, and the read-only policy does not ask the user first.
    if (isSecretPath(args.path)) {
      return {
        toolCallId: '' as ToolCallId,
        name: this.spec.name,
        error: `Refusing to read '${args.path}': the file may hold secrets and is not sent to the model.`,
      };
    }

    const filePath = await resolveCanonicalWithin(context.workspaceRoot, args.path);
    if (isSecretPath(filePath)) {
      return {
        toolCallId: '' as ToolCallId,
        name: this.spec.name,
        error: `Refusing to read '${args.path}': the file may hold secrets and is not sent to the model.`,
      };
    }

    const stats = await stat(filePath);
    if (!stats.isFile()) {
      return {
        toolCallId: '' as ToolCallId,
        name: this.spec.name,
        error: `Not a file: ${args.path}`,
      };
    }

    const content = await readFile(filePath, 'utf-8');
    const lines = content.split('\n');
    const offset = args.offset ?? 0;
    const limit = args.limit ?? lines.length;
    const selected = lines.slice(offset, offset + limit).join('\n');

    return { toolCallId: '' as ToolCallId, name: this.spec.name, output: selected };
  }
}

// ============================================================================
// Write Tool
// ============================================================================

const WriteSchema = z.object({
  path: z.string().describe('Path to the file, relative to the workspace'),
  content: z.string().describe('Content to write'),
  mode: z.number().int().optional().describe('File mode (default: 0o644)'),
});

export class WriteTool extends BaseTool {
  constructor() {
    super({
      name: 'write',
      description: 'Create or overwrite a file within the workspace',
      inputSchema: WriteSchema,
      risk: 'write',
      permission: 'ask',
      timeoutSeconds: 10,
    });
  }

  protected async execute(
    args: z.infer<typeof WriteSchema>,
    context: { workspaceRoot: string }
  ): Promise<ToolResult> {
    const filePath = await resolveCanonicalWithin(context.workspaceRoot, args.path);
    await writeFile(filePath, args.content, { mode: args.mode ?? 0o644 });
    return { toolCallId: '' as ToolCallId, name: this.spec.name, output: `Written ${args.path}` };
  }
}

// ============================================================================
// Edit Tool (string replacement)
// ============================================================================

const EditSchema = z.object({
  path: z.string().describe('Path to the file, relative to the workspace'),
  oldString: z.string().describe('Text to replace (must match exactly, including whitespace)'),
  newString: z.string().describe('Replacement text'),
  replaceAll: z.boolean().default(false).describe('Replace all occurrences'),
});

export class EditTool extends BaseTool {
  constructor() {
    super({
      name: 'edit',
      description: 'Edit a file by replacing a specific string',
      inputSchema: EditSchema,
      risk: 'write',
      permission: 'ask',
      timeoutSeconds: 10,
    });
  }

  protected async execute(
    args: z.infer<typeof EditSchema>,
    context: { workspaceRoot: string }
  ): Promise<ToolResult> {
    const filePath = await resolveCanonicalWithin(context.workspaceRoot, args.path);
    const content = await readFile(filePath, 'utf-8');

    if (!content.includes(args.oldString)) {
      return {
        toolCallId: '' as ToolCallId,
        name: this.spec.name,
        error: `Old string not found in ${args.path}`,
      };
    }

    const occurrences = content.split(args.oldString).length - 1;
    if (occurrences > 1 && !args.replaceAll) {
      return {
        toolCallId: '' as ToolCallId,
        name: this.spec.name,
        error: `Multiple occurrences found (${occurrences}). Use replaceAll: true or provide more context.`,
      };
    }

    const newContent = args.replaceAll
      ? content.split(args.oldString).join(args.newString)
      : content.replace(args.oldString, args.newString);

    await writeFile(filePath, newContent, 'utf-8');
    return { toolCallId: '' as ToolCallId, name: this.spec.name, output: `Edited ${args.path}` };
  }
}

// ============================================================================
// MultiEdit Tool
// ============================================================================

const MultiEditItemSchema = z.object({
  oldString: z.string(),
  newString: z.string(),
  replaceAll: z.boolean().default(false),
});

const MultiEditSchema = z.object({
  path: z.string().describe('Path to the file, relative to the workspace'),
  edits: z.array(MultiEditItemSchema).min(1).describe('Array of edits to apply sequentially'),
});

export class MultiEditTool extends BaseTool {
  constructor() {
    super({
      name: 'multi_edit',
      description: 'Apply multiple edits to a file sequentially',
      inputSchema: MultiEditSchema,
      risk: 'write',
      permission: 'ask',
      timeoutSeconds: 15,
    });
  }

  protected async execute(
    args: z.infer<typeof MultiEditSchema>,
    context: { workspaceRoot: string }
  ): Promise<ToolResult> {
    const filePath = await resolveCanonicalWithin(context.workspaceRoot, args.path);
    let content = await readFile(filePath, 'utf-8');

    for (let i = 0; i < args.edits.length; i++) {
      const edit = args.edits[i]!;
      if (!content.includes(edit.oldString)) {
        return {
          toolCallId: '' as ToolCallId,
          name: this.spec.name,
          error: `Edit ${i + 1}: old string not found in ${args.path}`,
        };
      }
      if (edit.replaceAll) {
        content = content.split(edit.oldString).join(edit.newString);
      } else {
        content = content.replace(edit.oldString, edit.newString);
      }
    }

    await writeFile(filePath, content, 'utf-8');
    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      output: `Applied ${args.edits.length} edits to ${args.path}`,
    };
  }
}

// ============================================================================
// List Tool
// ============================================================================

const ListSchema = z.object({
  path: z.string().default('.').describe('Directory to list, relative to the workspace'),
});

export class ListTool extends BaseTool {
  constructor() {
    super({
      name: 'list',
      description: 'List entries of a directory within the workspace',
      inputSchema: ListSchema,
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 10,
    });
  }

  protected async execute(
    args: z.infer<typeof ListSchema>,
    context: { workspaceRoot: string }
  ): Promise<ToolResult> {
    const dirPath = await resolveCanonicalWithin(context.workspaceRoot, args.path);
    const stats = await stat(dirPath);
    if (!stats.isDirectory()) {
      return {
        toolCallId: '' as ToolCallId,
        name: this.spec.name,
        error: `Not a directory: ${args.path}`,
      };
    }

    const entries = await readdir(dirPath, { withFileTypes: true });
    const sorted = entries.sort((a, b) =>
      a.isDirectory() === b.isDirectory() ? 0 : a.isDirectory() ? -1 : 1
    );
    const lines = sorted.map((e) => e.name + (e.isDirectory() ? '/' : ''));
    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      output: lines.join('\n') || '(empty)',
    };
  }
}

// ============================================================================
// Glob Tool
// ============================================================================

const GlobSchema = z.object({
  pattern: z.string().describe('Glob pattern (e.g., **/*.ts)'),
  path: z.string().default('.').describe('Base directory for pattern'),
});

export class GlobTool extends BaseTool {
  constructor() {
    super({
      name: 'glob',
      description: 'Find files by name pattern within the workspace',
      inputSchema: GlobSchema,
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 15,
    });
  }

  protected async execute(
    args: z.infer<typeof GlobSchema>,
    context: { workspaceRoot: string }
  ): Promise<ToolResult> {
    // The pattern is relative to the base directory: a pattern that walks
    // out of it would return the names of the files of the machine.
    if (!isSafeGlobPattern(args.pattern)) {
      return {
        toolCallId: '' as ToolCallId,
        name: this.spec.name,
        error: `Invalid pattern '${args.pattern}': the pattern must stay inside the workspace.`,
      };
    }

    const basePath = await resolveCanonicalWithin(context.workspaceRoot, args.path);
    const matches = await glob(args.pattern, {
      cwd: basePath,
      absolute: false,
      nodir: true,
      dot: false,
    });
    const sorted = matches.sort();
    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      output: sorted.join('\n') || '(no matches)',
    };
  }
}

/**
 * Whether a glob pattern stays inside its base directory.
 *
 * The base directory is not enough: the pattern itself can name an absolute
 * path or walk to a parent directory.
 */
function isSafeGlobPattern(pattern: string): boolean {
  if (pattern.trim() === '') {
    return false;
  }
  if (isAbsolute(pattern)) {
    return false;
  }
  return !pattern.split(/[/\\]/).includes('..');
}

// ============================================================================
// Grep Tool
// ============================================================================

const GrepSchema = z.object({
  pattern: z.string().describe('Regular expression to search for'),
  path: z.string().default('.').describe('File or directory to search'),
  include: z.string().optional().describe('Glob pattern for files to include'),
  exclude: z.string().optional().describe('Glob pattern for files to exclude'),
});

export class GrepTool extends BaseTool {
  constructor() {
    super({
      name: 'grep',
      description: 'Search file contents within the workspace',
      inputSchema: GrepSchema,
      risk: 'read',
      permission: 'read-only',
      timeoutSeconds: 30,
    });
  }

  protected async execute(
    args: z.infer<typeof GrepSchema>,
    context: {
      readonly workspaceRoot: string;
      readonly sessionId?: string;
      readonly abortSignal: AbortSignal;
    }
  ): Promise<ToolResult> {
    const searchPath = await resolveCanonicalWithin(context.workspaceRoot, args.path);
    const stats = await stat(searchPath);
    const regex = new RegExp(args.pattern);
    const matches: string[] = [];

    const files = stats.isFile()
      ? [searchPath]
      : await glob('**/*', {
          cwd: searchPath,
          absolute: true,
          nodir: true,
          dot: false,
          ignore: args.exclude ? [args.exclude] : undefined,
        });

    for (const file of files) {
      if (args.include && !new RegExp(args.include.replace(/\*/g, '.*')).test(file)) continue;

      // Every file that is opened is checked: the name of a link can hide a
      // file of the workspace, and a link can point outside of it.
      if (isSecretPath(file)) continue;

      let resolved: string;
      try {
        resolved = await resolveCanonicalWithin(context.workspaceRoot, file);
      } catch {
        // The file is outside of the workspace: it is not searched.
        continue;
      }
      if (isSecretPath(resolved)) continue;

      try {
        const content = await readFile(resolved, 'utf-8');
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]!;
          if (regex.test(line)) {
            const relPath = file.replace(`${context.workspaceRoot!}/`, '');
            matches.push(`${relPath}:${i + 1}:${lines[i]}`);
            if (matches.length >= 200) break;
          }
        }
        if (matches.length >= 200) break;
      } catch {
        // Skip unreadable files
      }
    }

    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      output: matches.length > 0 ? matches.join('\n') : '(no matches)',
    };
  }
}
