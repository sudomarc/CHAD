/**
 * Filesystem tools: Read, Write, Edit, MultiEdit, List, Glob, Grep.
 */

import { open, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { glob } from 'glob';
import { z } from 'zod';
import type { ToolCallId, ToolDiff, ToolResult } from '../../domain/contracts.js';
import { BaseTool, isMissingFileError, isSecretPath, resolveCanonicalWithin } from './base.js';

/**
 * Maximum number of characters of a file content carried by a diff.
 *
 * The diff shows the content before and after the change: a file of several
 * megabytes would fill the screen and the memory of the interface. The
 * content is cut at this limit, on both sides of the change, so the two
 * sides always hold the same part of the file.
 */
const MAX_DIFF_CONTENT_CHARS = 64_000;

/**
 * The content of a file, with the part that was left out marked.
 */
interface FileContent {
  readonly content: string;
  /** True when a part of the file is missing. */
  readonly truncated: boolean;
}

/**
 * Build the change carried by the result of a file tool.
 *
 * The content is bounded here, at the place where it is captured: the
 * interface receives a change it can show without reading the file again.
 *
 * The content before the change can be missing: a file that cannot be read
 * can still be written. The change then says that the previous content is
 * unknown, instead of showing an empty file that was never there.
 */
function buildDiff(path: string, before: FileContent | null, after: FileContent): ToolDiff {
  if (!before) {
    return {
      path,
      before: '',
      after: after.content,
      truncated: after.truncated,
      beforeUnavailable: true,
    };
  }

  return {
    path,
    before: before.content,
    after: after.content,
    truncated: before.truncated || after.truncated,
  };
}

/**
 * Cut a content that is too large.
 *
 * The marker of the cut is not part of the content: it would be compared
 * with the other side of the change, and the cut would look like a change
 * of the file. The fact that the content is cut is carried beside it.
 */
function boundContent(content: string): FileContent {
  if (content.length <= MAX_DIFF_CONTENT_CHARS) {
    return { content, truncated: false };
  }

  return { content: cutAtCharacter(content, MAX_DIFF_CONTENT_CHARS), truncated: true };
}

/**
 * Cut a text at a limit, without splitting a character.
 *
 * A character that needs two units is kept whole: a cut in the middle of it
 * would leave a piece of a character in the content.
 */
function cutAtCharacter(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }

  const code = text.charCodeAt(limit - 1);
  const isHighSurrogate = code >= 0xd800 && code <= 0xdbff;
  return text.slice(0, isHighSurrogate ? limit - 1 : limit);
}

/**
 * Read the content of a file before a change.
 *
 * A file that does not exist yet has no content: the change then shows every
 * line as added.
 *
 * Only the beginning of a large file is read: the change is cut anyway, and
 * a file of several megabytes must not fill the memory of the process. The
 * cut is at the same place as the one of the new content, so the two sides
 * of the change hold the same part of the file.
 *
 * A file that cannot be read gives `null`: the write must not fail because
 * the diff cannot be computed.
 */
async function readExistingContent(filePath: string): Promise<FileContent | null> {
  let handle: FileHandle;
  try {
    handle = await open(filePath, 'r');
  } catch (error) {
    if (isMissingFileError(error)) {
      return { content: '', truncated: false };
    }
    // The file exists but cannot be read: the change is still written.
    return null;
  }

  try {
    const decoder = new StringDecoder('utf-8');
    const buffer = Buffer.alloc(16 * 1024);
    let content = '';
    let truncated = false;

    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) {
        break;
      }

      // The decoder keeps a character that is cut by a chunk of the read
      // instead of replacing it: the end of the content is a character, not
      // a piece of one.
      content += decoder.write(buffer.subarray(0, bytesRead));

      if (content.length > MAX_DIFF_CONTENT_CHARS) {
        content = cutAtCharacter(content, MAX_DIFF_CONTENT_CHARS);
        truncated = true;
        break;
      }
    }

    if (!truncated) {
      content += decoder.end();
      if (content.length > MAX_DIFF_CONTENT_CHARS) {
        content = cutAtCharacter(content, MAX_DIFF_CONTENT_CHARS);
        truncated = true;
      }
    }

    return { content, truncated };
  } finally {
    await handle.close();
  }
}

// ============================================================================
// Read Tool
// ============================================================================

/** The lines a read returns when no limit is given. */
const DEFAULT_READ_LINES = 2000;
/** The most characters a read returns, whatever the limit is. */
const MAX_READ_CHARS = 256_000;
/** The most entries a list or a glob returns. */
const MAX_LIST_ENTRIES = 1000;
/** The largest file a search opens. */
const MAX_SEARCH_FILE_BYTES = 1_000_000;

const ReadSchema = z.object({
  path: z.string().describe('Path to the file, relative to the workspace'),
  offset: z.number().int().nonnegative().optional().describe('Line offset to start reading from'),
  limit: z
    .number()
    .int()
    .positive()
    .max(10_000)
    .optional()
    .describe('Maximum number of lines to read'),
});

/**
 * Read the lines of a file between an offset and a limit, bounded.
 *
 * The file is read in chunks and the reading stops when the lines are
 * collected or the character bound is reached: a file of several
 * gigabytes, or a single line without end, must not fill the memory of
 * the process or the context of the model. The cut is reported.
 */
async function readBoundedLines(
  filePath: string,
  offset: number,
  limit: number
): Promise<{ text: string; truncated: boolean }> {
  const handle = await open(filePath, 'r');
  try {
    const decoder = new StringDecoder('utf-8');
    const buffer = Buffer.alloc(16 * 1024);
    const selected: string[] = [];
    let selectedChars = 0;
    let lineIndex = 0;
    let partial = '';
    let truncated = false;
    let endsWithNewline = false;

    const takeLine = (line: string): boolean => {
      if (lineIndex < offset) {
        lineIndex++;
        return true;
      }
      if (selected.length >= limit) {
        truncated = true;
        return false;
      }
      lineIndex++;
      if (selectedChars + line.length > MAX_READ_CHARS) {
        selected.push(cutAtCharacter(line, Math.max(0, MAX_READ_CHARS - selectedChars)));
        truncated = true;
        return false;
      }
      selected.push(line);
      selectedChars += line.length + 1;
      return true;
    };

    let reading = true;
    while (reading) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      const chunk = decoder.write(buffer.subarray(0, bytesRead));
      endsWithNewline = chunk.endsWith('\n');
      partial += chunk;
      // A line without end is cut at the bound instead of growing.
      if (partial.length > MAX_READ_CHARS && !partial.includes('\n')) {
        reading = takeLine(partial);
        partial = '';
        break;
      }
      let newline = partial.indexOf('\n');
      while (newline >= 0) {
        const line = partial.slice(0, newline);
        partial = partial.slice(newline + 1);
        if (!takeLine(line)) {
          reading = false;
          break;
        }
        newline = partial.indexOf('\n');
      }
    }
    if (reading) {
      partial += decoder.end();
      if (partial.length > 0 || selected.length === 0) {
        takeLine(partial);
      }
    }

    // The final newline of the file is part of its content.
    const text =
      selected.join('\n') + (endsWithNewline && !truncated && selected.length > 0 ? '\n' : '');
    return {
      text: truncated
        ? `${text}\n...[read truncated: use offset and limit to read the rest]`
        : text,
      truncated,
    };
  } finally {
    await handle.close();
  }
}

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

    const { text, truncated } = await readBoundedLines(
      filePath,
      args.offset ?? 0,
      args.limit ?? DEFAULT_READ_LINES
    );

    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      output: text,
      truncated,
    };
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
    // The content before the change is captured first: it is what the
    // interface shows to the user.
    const before = await readExistingContent(filePath);

    await writeFile(filePath, args.content, { mode: args.mode ?? 0o644 });

    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      output: `Written ${args.path}`,
      diff: buildDiff(args.path, before, boundContent(args.content)),
    };
  }
}

// ============================================================================
// Edit Tool (string replacement)
// ============================================================================

const EditSchema = z.object({
  path: z.string().describe('Path to the file, relative to the workspace'),
  oldString: z
    .string()
    .min(1)
    .describe('Text to replace (must match exactly, including whitespace)'),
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

    // The replacement is literal: a new string that holds `$$` or `$&`
    // (a price, a shell variable, a regex) must land in the file as it
    // was written, not as a substitution pattern of String.replace.
    const newContent = args.replaceAll
      ? content.split(args.oldString).join(args.newString)
      : content.replace(args.oldString, () => args.newString);

    await writeFile(filePath, newContent, 'utf-8');
    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      output: `Edited ${args.path}`,
      diff: buildDiff(args.path, boundContent(content), boundContent(newContent)),
    };
  }
}

// ============================================================================
// MultiEdit Tool
// ============================================================================

const MultiEditItemSchema = z.object({
  oldString: z.string().min(1),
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
    const before = await readFile(filePath, 'utf-8');
    let content = before;

    for (const [i, edit] of args.edits.entries()) {
      if (!content.includes(edit.oldString)) {
        return {
          toolCallId: '' as ToolCallId,
          name: this.spec.name,
          error: `Edit ${i + 1}: old string not found in ${args.path}`,
        };
      }
      const occurrences = content.split(edit.oldString).length - 1;
      if (occurrences > 1 && !edit.replaceAll) {
        return {
          toolCallId: '' as ToolCallId,
          name: this.spec.name,
          error: `Edit ${i + 1}: multiple occurrences found (${occurrences}). Use replaceAll: true or provide more context.`,
        };
      }
      // Literal replacement, like the edit tool: `$$` and `$&` in the new
      // string are text, not substitution patterns.
      content = edit.replaceAll
        ? content.split(edit.oldString).join(edit.newString)
        : content.replace(edit.oldString, () => edit.newString);
    }

    await writeFile(filePath, content, 'utf-8');
    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      output: `Applied ${args.edits.length} edits to ${args.path}`,
      diff: buildDiff(args.path, boundContent(before), boundContent(content)),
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
    const lines = sorted
      .slice(0, MAX_LIST_ENTRIES)
      .map((e) => e.name + (e.isDirectory() ? '/' : ''));
    if (sorted.length > MAX_LIST_ENTRIES) {
      lines.push(`...[${sorted.length - MAX_LIST_ENTRIES} more entries were not listed]`);
    }
    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      output: lines.join('\n') || '(empty)',
      truncated: sorted.length > MAX_LIST_ENTRIES,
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
      ignore: ['**/node_modules/**'],
    });
    const sorted = matches.sort();
    const shown = sorted.slice(0, MAX_LIST_ENTRIES);
    if (sorted.length > MAX_LIST_ENTRIES) {
      shown.push(`...[${sorted.length - MAX_LIST_ENTRIES} more matches were not listed]`);
    }
    return {
      toolCallId: '' as ToolCallId,
      name: this.spec.name,
      output: shown.join('\n') || '(no matches)',
      truncated: sorted.length > MAX_LIST_ENTRIES,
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
  pattern: z.string().max(1000).describe('Regular expression to search for'),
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
          ignore: ['**/node_modules/**', ...(args.exclude ? [args.exclude] : [])],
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
        // A very large file is not opened: its content would fill the
        // memory, and a match inside it is rarely the one that is sought.
        if ((await stat(resolved)).size > MAX_SEARCH_FILE_BYTES) continue;
        const content = await readFile(resolved, 'utf-8');
        const lines = content.split('\n');
        for (const [i, line] of lines.entries()) {
          if (line !== undefined && regex.test(line)) {
            const relPath = file.replace(`${context.workspaceRoot}/`, '');
            matches.push(`${relPath}:${i + 1}:${line.slice(0, 500)}`);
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
