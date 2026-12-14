/**
 * TOML helpers for the configuration writer.
 *
 * The writer edits a configuration file in place: it keeps the comments, the
 * formatting and the tables it does not own. Finding a table or a key in the
 * raw text needs more than a regular expression — a table header can be
 * quoted, a header or a key can appear inside a multi-line string, a `#` can
 * be the content of a string, and a value can span several lines.
 *
 * The document is therefore read with a small state machine: the scanner
 * knows when it is inside a string or inside a bracket, and a header or a key
 * is only recognised outside of them.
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
  /** The comment that follows the value, with its `#`. */
  readonly comment: string;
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
 * The state of a value that spans several lines.
 *
 * The scanner keeps it between two lines: a string that is not closed and an
 * array that is not closed are continued by the next line.
 */
interface ValueState {
  /** The delimiter of the multi-line string that is open, if any. */
  readonly openString?: string;
  /** The number of brackets that are still open. */
  readonly depth: number;
}

/** The result of the scan of the value of a key. */
interface ValueScan {
  readonly state: ValueState;
  /** The comment that follows the value. */
  readonly comment: string;
  /** Whether the value ends on the scanned line. */
  readonly complete: boolean;
}

/**
 * Scan the value of a key, starting at the given position.
 *
 * The strings are skipped as a whole: a `#` inside a string is the content
 * of the string, not the start of a comment. A multi-line string stays open
 * until its delimiter is found, and the brackets are only counted outside of
 * the strings.
 */
function scanValue(line: string, start: number, state: ValueState): ValueScan {
  let openString = state.openString;
  let depth = state.depth;
  let position = start;
  let comment = '';

  // A string that was opened on a previous line: its content is the
  // beginning of this line, up to its closing delimiter.
  if (openString) {
    const end = line.indexOf(openString, position);
    if (end === -1) {
      // The whole line is the content of the string.
      return { state: { openString, depth }, comment: '', complete: false };
    }
    position = end + openString.length;
    openString = undefined;
  }

  while (position < line.length) {
    const char = line[position];

    if (char === '#') {
      comment = line.slice(position);
      position = line.length;
      break;
    }

    if (char === '"' || char === "'") {
      const delimiter = char.repeat(3);
      if (line.startsWith(delimiter, position)) {
        const end = line.indexOf(delimiter, position + delimiter.length);
        if (end === -1) {
          // The string continues on the next lines.
          return { state: { openString: delimiter, depth }, comment: '', complete: false };
        }
        position = end + delimiter.length;
        continue;
      }

      // A string on one line: it ends at the next quote of the same kind.
      // An escaped quote is the content of the string, not its end.
      let end = position + 1;
      while (end < line.length) {
        if (char === '"' && line[end] === '\\') {
          end += 2;
          continue;
        }
        if (line[end] === char) {
          break;
        }
        end += 1;
      }
      position = end >= line.length ? line.length : end + 1;
      continue;
    }

    if (char === '[' || char === '{') {
      depth += 1;
      position += 1;
      continue;
    }

    if (char === ']' || char === '}') {
      depth -= 1;
      position += 1;
      continue;
    }

    position += 1;
  }

  return {
    state: { openString, depth },
    comment,
    complete: openString === undefined && depth <= 0,
  };
}

/**
 * Parse the raw text of a TOML document.
 *
 * The headers and the keys that appear inside a multi-line string or inside
 * a bracket are ignored: a string that happens to contain `[chad]` is not a
 * table, and an array that contains `model = "x"` is not a key.
 */
export function scanTomlDocument(content: string): TomlDocument {
  const lines = content.split('\n');
  const tables: TomlTable[] = [];
  const keys: TomlKey[] = [];
  let currentTable = '';

  /** The state of the value that is currently open. */
  let state: ValueState = { depth: 0 };
  /** The key whose value is open; it is recorded when the value ends. */
  let pending: { key: string; line: number } | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = (lines[index] ?? '').trim();

    // A line that continues a value: it cannot hold a header or a key.
    const continuation = state.openString !== undefined || state.depth > 0;

    if (!continuation) {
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

      pending = { key: assignment.key, line: index };
      state = { depth: 0 };
      const scan = scanValue(trimmed, assignment.valueStart, state);
      state = scan.state;

      if (scan.complete) {
        keys.push({
          table: currentTable,
          key: pending.key,
          line: index,
          endLine: index,
          comment: scan.comment,
        });
        pending = undefined;
      }
      continue;
    }

    const scan = scanValue(trimmed, 0, state);
    state = scan.state;

    if (scan.complete && pending) {
      keys.push({
        table: currentTable,
        key: pending.key,
        line: pending.line,
        endLine: index,
        comment: scan.comment,
      });
      pending = undefined;
    }
  }

  return { lines, tables, keys };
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
    // A value that spans several lines is replaced by the new one, and the
    // comment of the assignment is kept.
    const replacement = existing.comment ? `${rendered} ${existing.comment}` : rendered;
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

/**
 * Set and remove the keys of a table in one edit.
 *
 * The configuration of a provider is published with a single replacement: a
 * command that reads the file between the two edits would see a provider
 * without its model.
 */
export function updateTomlTable(
  content: string,
  tableName: string,
  values: Readonly<Record<string, string | number | boolean>>,
  removedKeys: readonly string[],
  renderValue: (key: string, value: string | number | boolean) => string
): string {
  let updated = setTomlTableKeys(content, tableName, values, renderValue);

  for (const key of removedKeys) {
    updated = removeTomlTableKey(updated, tableName, key);
  }

  return updated;
}

/** Join the lines, keeping the trailing newline of the original document. */
function joinLines(lines: readonly string[], original: string): string {
  const content = lines.join('\n');
  if (original.endsWith('\n') && !content.endsWith('\n')) {
    return `${content}\n`;
  }
  return content;
}
