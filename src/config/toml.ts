/**
 * TOML helpers for the configuration writer.
 *
 * The writer edits a configuration file in place: it keeps the comments, the
 * formatting and the tables it does not own. Finding a table or a key in the
 * raw text needs more than a regular expression — a table header can be
 * quoted, and a header or a key can appear inside a multi-line string.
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
}

/** A parsed TOML document: its tables and its key assignments. */
export interface TomlDocument {
  readonly lines: readonly string[];
  readonly tables: readonly TomlTable[];
  readonly keys: readonly TomlKey[];
}

/** Count how many times a delimiter appears in a line. */
function countOccurrences(line: string, delimiter: string): number {
  let count = 0;
  let index = line.indexOf(delimiter);
  while (index !== -1) {
    count += 1;
    index = line.indexOf(delimiter, index + delimiter.length);
  }
  return count;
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

/** Parse the key of a `key = value` line. */
function parseKeyAssignment(trimmed: string): string | undefined {
  const match = /^([A-Za-z0-9_-]+|"[^"]*"|'[^']*')\s*=/.exec(trimmed);
  if (!match?.[1]) {
    return undefined;
  }
  return normalizeKeyPart(match[1]);
}

/**
 * Parse the raw text of a TOML document.
 *
 * Headers and key assignments inside a multi-line string are ignored, so a
 * string that happens to contain `[chad]` is not mistaken for a table.
 */
export function scanTomlDocument(content: string): TomlDocument {
  const lines = content.split('\n');
  const tables: TomlTable[] = [];
  const keys: TomlKey[] = [];
  let openDelimiter: string | undefined;
  let currentTable = '';

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';

    if (openDelimiter) {
      if (line.includes(openDelimiter)) {
        openDelimiter = undefined;
      }
      continue;
    }

    const trimmed = line.trim();

    // A multi-line string opens with a delimiter; an odd number of
    // delimiters on the line means the string continues on the next line.
    for (const delimiter of ['"""', "'''"]) {
      if (countOccurrences(line, delimiter) % 2 === 1) {
        openDelimiter = delimiter;
        break;
      }
    }
    if (openDelimiter) {
      continue;
    }

    const header = parseTableHeader(trimmed);
    if (header) {
      tables.push({ name: header.name, headerLine: index, isArray: header.isArray });
      currentTable = header.isArray ? '' : header.name;
      continue;
    }

    const key = parseKeyAssignment(trimmed);
    if (key) {
      keys.push({ table: currentTable, key, line: index });
    }
  }

  return { lines, tables, keys };
}

/** Find the table headers of a TOML document. */
export function scanTomlTables(content: string): TomlTable[] {
  return [...scanTomlDocument(content).tables];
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
  const newKeys: string[] = [];

  for (const [key, value] of Object.entries(values)) {
    const rendered = renderValue(key, value);
    const existing = tableKeys.find((item) => item.key === key);

    if (existing) {
      const { comment } = splitComment(lines[existing.line] ?? '');
      lines[existing.line] = comment ? `${rendered} ${comment}` : rendered;
      continue;
    }

    newKeys.push(rendered);
  }

  if (newKeys.length > 0) {
    // A new key is written after the keys the table already has, so the
    // existing order of the file is kept.
    const lastKeyLine = tableKeys.reduce((last, item) => Math.max(last, item.line), -1);
    const insertionLine = lastKeyLine === -1 ? table.headerLine + 1 : lastKeyLine + 1;
    lines.splice(insertionLine, 0, ...newKeys);
  }

  return joinLines(lines, content);
}

/**
 * Remove a key of a table, preserving the rest of the document.
 *
 * The assignment and its comment are removed together. A key that is not
 * there leaves the document unchanged.
 */
export function removeTomlTableKey(content: string, tableName: string, key: string): string {
  const document = scanTomlDocument(content);
  const target = document.keys.find((item) => item.table === tableName && item.key === key);

  if (!target) {
    return content;
  }

  const lines = [...document.lines];
  lines.splice(target.line, 1);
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
