/**
 * Line diff for the file tools.
 *
 * The diff is computed here and not in the interface: the tool result
 * carries the content before and after the change, and the interface only
 * renders it. The module has no dependency on Ink, so it can be tested on
 * its own.
 */

export type DiffLineKind = 'context' | 'added' | 'removed';

export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
  /** Number of the line in the file before the change. */
  readonly oldNumber?: number;
  /** Number of the line in the file after the change. */
  readonly newNumber?: number;
}

export interface DiffHunk {
  /** First line of the hunk in the file before the change. */
  readonly oldStart: number;
  /** Number of lines of the hunk in the file before the change. */
  readonly oldCount: number;
  /** First line of the hunk in the file after the change. */
  readonly newStart: number;
  /** Number of lines of the hunk in the file after the change. */
  readonly newCount: number;
  readonly lines: readonly DiffLine[];
}

export interface FileDiff {
  /** Path of the file, as the tool received it. */
  readonly path: string;
  readonly hunks: readonly DiffHunk[];
  /** Number of lines that were added. */
  readonly added: number;
  /** Number of lines that were removed. */
  readonly removed: number;
  /** True when a part of the change was left out. */
  readonly truncated: boolean;
  /** Number of lines that were left out. */
  readonly omittedLines: number;
}

export interface DiffOptions {
  /** Number of context lines kept around a change. */
  readonly context?: number;
  /**
   * Maximum number of lines of the diff.
   *
   * The lines that do not fit are left out and counted: the rendering says
   * how many lines are missing instead of growing without a limit.
   */
  readonly maxLines?: number;
}

const DEFAULT_CONTEXT = 3;
const DEFAULT_MAX_LINES = 200;

/**
 * Maximum number of cells of the table of the longest common subsequence.
 *
 * The table is quadratic: two files of ten thousand lines each would need a
 * hundred million cells. Above the limit the diff falls back to a coarse
 * comparison, which is still a truthful diff of the two contents.
 */
const MAX_LCS_CELLS = 2_000_000;

/**
 * Compute the difference between the content of a file before and after a
 * change.
 */
export function computeFileDiff(
  path: string,
  before: string,
  after: string,
  options: DiffOptions = {}
): FileDiff {
  const context = options.context ?? DEFAULT_CONTEXT;
  const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;

  const oldLines = splitLines(before);
  const newLines = splitLines(after);

  const script = diffLines(oldLines, newLines);
  const { added, removed } = countChanges(script);

  if (added === 0 && removed === 0) {
    return { path, hunks: [], added, removed, truncated: false, omittedLines: 0 };
  }

  const allHunks = buildHunks(script, context);
  const kept: DiffHunk[] = [];
  let used = 0;
  let omitted = 0;

  for (const hunk of allHunks) {
    if (used + hunk.lines.length <= maxLines) {
      kept.push(hunk);
      used += hunk.lines.length;
      continue;
    }

    // The hunk does not fit: the lines that would fit are kept, the rest is
    // counted.
    const room = maxLines - used;
    if (room > 0) {
      kept.push({ ...hunk, lines: hunk.lines.slice(0, room) });
      used += room;
      omitted += hunk.lines.length - room;
    } else {
      omitted += hunk.lines.length;
    }
  }

  return {
    path,
    hunks: kept,
    added,
    removed,
    truncated: omitted > 0,
    omittedLines: omitted,
  };
}

/** Split a content into lines, without a trailing empty line. */
function splitLines(content: string): string[] {
  if (content === '') {
    return [];
  }

  const lines = content.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

interface DiffStep {
  readonly kind: DiffLineKind;
  readonly text: string;
  readonly oldNumber?: number;
  readonly newNumber?: number;
}

/**
 * Build the list of the steps that turn the old lines into the new ones.
 */
function diffLines(oldLines: readonly string[], newLines: readonly string[]): DiffStep[] {
  // The common beginning and the common end are found first: the table of
  // the longest common subsequence is then computed on the part that really
  // changed, which is usually small.
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldMiddle = oldLines.slice(prefix, oldLines.length - suffix);
  const newMiddle = newLines.slice(prefix, newLines.length - suffix);

  const steps: DiffStep[] = [];
  for (let i = 0; i < prefix; i += 1) {
    const text = oldLines[i] ?? '';
    steps.push({ kind: 'context', text, oldNumber: i + 1, newNumber: i + 1 });
  }

  steps.push(...diffMiddle(oldMiddle, newMiddle, prefix));

  for (let i = 0; i < suffix; i += 1) {
    const oldIndex = oldLines.length - suffix + i;
    const newIndex = newLines.length - suffix + i;
    const text = oldLines[oldIndex] ?? '';
    steps.push({ kind: 'context', text, oldNumber: oldIndex + 1, newNumber: newIndex + 1 });
  }

  return steps;
}

/** Compare the parts of the files that differ. */
function diffMiddle(
  oldLines: readonly string[],
  newLines: readonly string[],
  offset: number
): DiffStep[] {
  if (oldLines.length === 0 && newLines.length === 0) {
    return [];
  }

  if (oldLines.length === 0 || newLines.length === 0) {
    const steps: DiffStep[] = [];
    oldLines.forEach((text, index) => {
      steps.push({ kind: 'removed', text, oldNumber: offset + index + 1 });
    });
    newLines.forEach((text, index) => {
      steps.push({ kind: 'added', text, newNumber: offset + index + 1 });
    });
    return steps;
  }

  if (oldLines.length * newLines.length > MAX_LCS_CELLS) {
    // The files are too different, or too large, for the exact comparison:
    // every old line is reported as removed and every new line as added.
    const steps: DiffStep[] = [];
    oldLines.forEach((text, index) => {
      steps.push({ kind: 'removed', text, oldNumber: offset + index + 1 });
    });
    newLines.forEach((text, index) => {
      steps.push({ kind: 'added', text, newNumber: offset + index + 1 });
    });
    return steps;
  }

  return longestCommonSubsequence(oldLines, newLines, offset);
}

/**
 * Compare two sequences with the longest common subsequence.
 *
 * The table holds the length of the longest common subsequence of the two
 * prefixes. The walk backwards from the end gives the steps.
 */
function longestCommonSubsequence(
  oldLines: readonly string[],
  newLines: readonly string[],
  offset: number
): DiffStep[] {
  const rows = oldLines.length + 1;
  const columns = newLines.length + 1;
  const table = new Uint32Array(rows * columns);

  for (let i = oldLines.length - 1; i >= 0; i -= 1) {
    for (let j = newLines.length - 1; j >= 0; j -= 1) {
      const index = i * columns + j;
      if (oldLines[i] === newLines[j]) {
        table[index] = (table[(i + 1) * columns + j + 1] ?? 0) + 1;
      } else {
        const down = table[(i + 1) * columns + j] ?? 0;
        const right = table[i * columns + j + 1] ?? 0;
        table[index] = down >= right ? down : right;
      }
    }
  }

  const steps: DiffStep[] = [];
  let i = 0;
  let j = 0;

  while (i < oldLines.length && j < newLines.length) {
    if (oldLines[i] === newLines[j]) {
      steps.push({
        kind: 'context',
        text: oldLines[i] ?? '',
        oldNumber: offset + i + 1,
        newNumber: offset + j + 1,
      });
      i += 1;
      j += 1;
      continue;
    }

    const down = table[(i + 1) * columns + j] ?? 0;
    const right = table[i * columns + j + 1] ?? 0;

    if (down >= right) {
      steps.push({ kind: 'removed', text: oldLines[i] ?? '', oldNumber: offset + i + 1 });
      i += 1;
    } else {
      steps.push({ kind: 'added', text: newLines[j] ?? '', newNumber: offset + j + 1 });
      j += 1;
    }
  }

  while (i < oldLines.length) {
    steps.push({ kind: 'removed', text: oldLines[i] ?? '', oldNumber: offset + i + 1 });
    i += 1;
  }

  while (j < newLines.length) {
    steps.push({ kind: 'added', text: newLines[j] ?? '', newNumber: offset + j + 1 });
    j += 1;
  }

  return steps;
}

/** Count the lines that were added and removed. */
function countChanges(steps: readonly DiffStep[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;

  for (const step of steps) {
    if (step.kind === 'added') added += 1;
    if (step.kind === 'removed') removed += 1;
  }

  return { added, removed };
}

/**
 * Group the steps into hunks.
 *
 * A hunk holds the changed lines and the context lines around them. The
 * changes that are far from each other are not merged: the file between them
 * is not shown.
 */
function buildHunks(steps: readonly DiffStep[], context: number): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let index = 0;

  while (index < steps.length) {
    const step = steps[index];
    if (!step || step.kind === 'context') {
      index += 1;
      continue;
    }

    // The beginning of the hunk: the context lines before the change.
    const start = Math.max(0, index - context);
    let end = index;
    while (end < steps.length) {
      const current = steps[end];
      if (!current) break;

      if (current.kind !== 'context') {
        end += 1;
        continue;
      }

      // A run of context lines longer than the context ends the hunk.
      let run = 0;
      while (end + run < steps.length && steps[end + run]?.kind === 'context') {
        run += 1;
      }
      if (run > context * 2) {
        break;
      }
      end += run;
    }

    // The end of the hunk: the context lines after the last change.
    const lastChange = lastChangedIndex(steps, index, end);
    const stop = Math.min(steps.length, lastChange + context + 1);
    const lines = steps.slice(start, stop);

    hunks.push({
      oldStart: firstNumber(lines, 'oldNumber') ?? 1,
      oldCount: lines.filter((line) => line.oldNumber !== undefined).length,
      newStart: firstNumber(lines, 'newNumber') ?? 1,
      newCount: lines.filter((line) => line.newNumber !== undefined).length,
      lines,
    });

    index = stop;
  }

  return hunks;
}

/** Index of the last changed step of a range. */
function lastChangedIndex(steps: readonly DiffStep[], from: number, to: number): number {
  for (let index = to - 1; index >= from; index -= 1) {
    if (steps[index]?.kind !== 'context') {
      return index;
    }
  }
  return from;
}

/** First number of a kind of line in a hunk. */
function firstNumber(
  lines: readonly DiffStep[],
  key: 'oldNumber' | 'newNumber'
): number | undefined {
  for (const line of lines) {
    const value = line[key];
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}
