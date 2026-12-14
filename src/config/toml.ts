/**
 * TOML helpers for the configuration writer.
 *
 * The writer edits a configuration file in place: it keeps the comments, the
 * formatting and the tables it does not own. Finding a table or a key in the
 * raw text needs more than a regular expression — a table header can be
 * quoted, a header or a key can appear inside a multi-line string, and a
 * value can span several lines.
 */

/** A table header found in a TOML document. */
export interface TomlTable {
  /** Dotted table name, for example `chad` or `chad.limits`. */
  readonly name: string;
  /** Zero-based index of the header line. */
  readonly headerLine: number;
  /** Whether the header is an array of tables (`[[name]]`). */
  readonly isArray: boolean;
}

/** A key assignment found in a TOML document. */
export interface TomlKey {
  /** Table the key belongs to; the empty string is the root table. */
  readonly table: string;
  /** Key name. */
  readonly key: string;
  /** Zero-based index of the line the assignment is written on. */
  readonly line: number;
  /**
   * Zero-based index of the last line of the value.
   *
   * A value can span several lines (a multi-line string, an array written
   * on several lines): the assignment then covers them all.
   */
  readonly endLine: number;
}

/** A parsed TOML document: its tables and its key assignments. */
export interface TomlDocument {
  readonly lines: readonly string[];
  readonly tables: readonly TomlTable[];
  readonly keys: readonly TomlKey[];
}

/** Normalise a raw key (`"chad"` or `chad`) to its plain name. */
function normalizeKeyPart(part: string): string {
  const trimmed = part.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** Whether a line starts a table header, and its parsed name. */
function parseTableHeader(trimmed: string): { name: string; isArray: boolean } | undefined {
  if (!trimmed.startsWith('[')) {
    return undefined;
  }

  const isArray = trimmed.startsWith('[[');
  const closing = trimmed.indexOf(isArray ? ']]' : ']', isArray ? 2 : 1);
  if (closing === -1) {
    return undefined;
  }

  const rawName = trimmed.slice(isArray ? 2 : 1, closing);
  const name = rawName
    .split('.')
    .map((part) => normalizeKeyPart(part))
    .filter((part) => part.length > 0)
    .join('.');

  return name ? { name, isArray } : undefined;
}

/** A key assignment: its name and where its value starts. */
interface KeyAssignment {
  readonly key: string;
  /** Index of the first character of the value, in the trimmed line. */
  readonly valueStart: number;
}

/** Parse the key of a `key = value` line. */
function parseKeyAssignment(trimmed: string): KeyAssignment | undefined {
  const match = /^([A-Za-z0-9_-]+|"[^"]*"|'[^']*')\s*=/.exec(trimmed);
  if (!match?.[1]) {
    return undefined;
  }
  return { key: normalizeKeyPart(match[1]), valueStart: match[0].length };
}

/**
 * Split a line into its content and its trailing comment.
 *
 * A `#` inside a string is not a comment.
 */
function splitComment(line: string): { content: string; comment: string } {
  let inBasic = false;
  let inLiteral = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];

    if (inBasic) {
      if (char === '\\') {
        index += 1;
        continue;
      }
      if (char === '"') {
        inBasic = false;
      }
      continue;
    }

    if (inLiteral) {
      if (char === "'") {
        inLiteral = false;
      }
      continue;
    }

    if (char === '"') {
      inBasic = true;
      continue;
    }
    if (char === "'") {
      inLiteral = true;
      continue;
    }
    if (char === '#') {
      return { content: line.slice(0, index), comment: line.slice(index) };
    }
  }

  return { content: line, comment: '' };
}

/**
 * How many brackets a line opens (a positive count) or closes (a negative
 * one), outside of the strings.
 */
function bracketDelta(line: string): number {
  let delta = 0;
  let inBasic = false;
  let inLiteral = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];

    if (inBasic) {
      if (char === '\\') {
        index += 1;
        continue;
      }
      if (char === '"') {
        inBasic = false;
      }
      continue;
    }

    if (inLiteral) {
      if (char === "'") {
        inLiteral = false;
      }
      continue;
    }

    if (char === '"') {
      inBasic = true;
      continue;
    }
    if (char === "'") {
      inLiteral = true;
      continue;
    }
    if (char === '[') {
      delta += 1;
      continue;
    }
    if (char === ']') {
      delta -= 1;
    }
  }

  return delta;
}

/** The delimiter of a multi-line string, when the value starts one. */
function multilineStringDelimiter(value: string): string | undefined {
  if (value.startsWith('"""')) {
    return '"""';
  }
  if (value.startsWith("'''")) {
    return "'''";
  }
  return undefined;
}

/**
 * Parse the raw text of a TOML document.
 *
 * The headers and the keys that appear inside a multi-line string or inside
 * a multi-line array are ignored: a string that happens to contain `[chad]`
 * is not a table, and an array that contains `model = "x"` is not a key.
 */
export function scanTomlDocument(content: string): TomlDocument {
  const lines = content.split('\n');
  const tables: TomlTable[] = [];
  const keys: TomlKey[] = [];
  let currentTable = '';

  for (let index = 0; index < lines.length; index += 1) {
    const startLine = index;
    const line = lines[index] ?? '';
    const { content: withoutComment } = splitComment(line);
    const trimmed = withoutComment.trim();

    const header = parseTableHeader(trimmed);
    if (header) {
      tables.push({ name: header.name, headerLine: index, isArray: header.isArray });
      currentTable = header.isArray ? '' : header.name;
      continue;
    }

    const assignment = parseKeyAssignment(trimmed);
    if (!assignment) {
      continue;
    }

    const value = trimmed.slice(assignment.valueStart).trim();
    let endLine = index;

    const delimiter = multilineStringDelimiter(value);
    if (delimiter) {
      // The value is a multi-line string when its delimiter is not closed on
      // the same line.
      if (!value.slice(delimiter.length).includes(delimiter)) {
        endLine = findStringEnd(lines, index, delimiter);
        index = endLine;
      }
    } else if (value.startsWith('[')) {
      const depth = bracketDelta(value);
      if (depth > 0) {
        endLine = findArrayEnd(lines, index, depth);
        index = endLine;
      }
    }

    keys.push({ table: currentTable, key: assignment.key, line: startLine, endLine });
  }

  return { lines, tables, keys };
}

/** The line where a multi-line string is closed. */
function findStringEnd(lines: readonly string[], start: number, delimiter: string): number {
  for (let index = start + 1; index < lines.length; index += 1) {
    const { content } = splitComment(lines[index] ?? '');
    if (content.includes(delimiter)) {
      return index;
    }
  }
  // The string is not closed: the document is invalid, but the value is
  // considered to cover the rest of the file.
  return lines.length - 1;
}

/** The line where a multi-line array is closed. */
function findArrayEnd(lines: readonly string[], start: number, depth: number): number {
  let current = depth;
  for (let index = start + 1; index < lines.length; index += 1) {
    const { content } = splitComment(lines[index] ?? '');
    current += bracketDelta(content);
    if (current <= 0) {
      return index;
    }
  }
  return lines.length - 1;
}

/** Find the table headers of a TOML document. */
export function scanTomlTables(content: string): TomlTable[] {
  return [...scanTomlDocument(content).tables];
}

/**
 * Set the keys of a table, preserving the rest of the document.
 *
 * The values are written in place: an existing assignment keeps its position
 * and its comment, a new key is added to the table. When the table does not
 * exist it is created — before a table with the same prefix, because a parent
 * table must be defined before its sub-tables.
 */
export function setTomlTableKeys(
  content: string,
  tableName: string,
  values: Readonly<Record<string, string | number | boolean>>,
  renderValue: (key: string, value: string | number | boolean) => string
): string {
  const document = scanTomlDocument(content);
  const lines = [...document.lines];
  const table = document.tables.find((item) => item.name === tableName && !item.isArray);

  if (!table) {
    const nested = document.tables.find(
      (item) => item.name.startsWith(`${tableName}.`) || item.name === tableName
    );

    const section = [
      `[${tableName}]`,
      ...Object.entries(values).map(([key, value]) => renderValue(key, value)),
    ];

    if (nested) {
      const newLines = [
        ...lines.slice(0, nested.headerLine),
        ...section,
        ...lines.slice(nested.headerLine),
      ];
      return joinLines(newLines, content);
    }

    while (lines.length > 0 && lines[lines.length - 1]?.trim() === '') {
      lines.pop();
    }
    if (lines.length > 0) {
      lines.push('');
    }
    lines.push(...section);
    return joinLines(lines, content);
  }

  const tableKeys = document.keys.filter((key) => key.table === tableName);
  const entries = Object.entries(values);

  // The existing values are replaced from the last line to the first one: a
  // value that spans several lines is replaced by a single line, and the
  // lines that follow it move.
  const replacements = entries
    .map(([key, value]) => {
      const existing = tableKeys.find((item) => item.key === key);
      return existing ? { existing, rendered: renderValue(key, value) } : undefined;
    })
    .filter((item): item is { existing: TomlKey; rendered: string } => item !== undefined)
    .sort((left, right) => right.existing.line - left.existing.line);

  for (const { existing, rendered } of replacements) {
    const { comment } = splitComment(lines[existing.line] ?? '');
    // A value that spans several lines is replaced by the new one.
    const replacement = comment ? `${rendered} ${comment}` : rendered;
    lines.splice(existing.line, existing.endLine - existing.line + 1, replacement);
  }

  const newKeys = entries
    .filter(([key]) => !tableKeys.some((item) => item.key === key))
    .map(([key, value]) => renderValue(key, value));

  if (newKeys.length > 0) {
    // The document is scanned again: the replacements above can have moved
    // the lines of the table. A new key is written after the values the
    // table already has, so the existing order of the file is kept and a
    // multi-line value stays complete.
    const updated = scanTomlDocument(joinLines(lines, content));
    const updatedKeys = updated.keys.filter((key) => key.table === tableName);
    const lastKeyLine = updatedKeys.reduce((last, item) => Math.max(last, item.endLine), -1);
    const insertionLine = lastKeyLine === -1 ? table.headerLine + 1 : lastKeyLine + 1;
    lines.splice(insertionLine, 0, ...newKeys);
  }

  return joinLines(lines, content);
}

/**
 * Remove a key of a table, preserving the rest of the document.
 *
 * The assignment and its comment are removed together, and a value that
 * spans several lines is removed with them.
 */
export function removeTomlTableKey(content: string, tableName: string, key: string): string {
  const document = scanTomlDocument(content);
  const target = document.keys.find((item) => item.table === tableName && item.key === key);

  if (!target) {
    return content;
  }

  const lines = [...document.lines];
  lines.splice(target.line, target.endLine - target.line + 1);
  return joinLines(lines, content);
}

/** Join the lines, keeping the trailing newline of the original document. */
function joinLines(lines: readonly string[], original: string): string {
  const content = lines.join('\n');
  if (original.endsWith('\n') && !content.endsWith('\n')) {
    return `${content}\n`;
  }
  return content;
}
