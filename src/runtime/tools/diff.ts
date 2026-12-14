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
  /** True when the line is not closed by a newline. */
  readonly noNewline?: boolean;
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

  const old = splitLines(before);
  const updated = splitLines(after);

  const script = diffLines(
    comparedLines(old),
    comparedLines(updated),
    old.endsWithNewline,
    updated.endsWithNewline
  );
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

/**
 * The lines of a content, and the state of its last line.
 *
 * The last line of a file is a line of its own only when the file ends with
 * a newline: `'one\n'` holds one line, `'one'` holds one line too, but the
 * second one is not closed. The difference is kept here: a change that only
 * removes the last newline is a change.
 */
interface SplitContent {
  readonly lines: readonly string[];
  /** True when the content ends with a newline. */
  readonly endsWithNewline: boolean;
}

/** Split a content into lines, without a trailing empty line. */
function splitLines(content: string): SplitContent {
  if (content === '') {
    return { lines: [], endsWithNewline: false };
  }

  const lines = content.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  return { lines, endsWithNewline: content.endsWith('\n') };
}

/**
 * A line of a file, with the key used to compare it with another line.
 *
 * The last line of a file that is not closed by a newline is not the same
 * line as the last line of a file that is: the two are compared with
 * different keys, so the change of the newline is shown like any other
 * change.
 */
interface ComparedLine {
  /** The text of the line, as it is shown. */
  readonly text: string;
  /** The key used to compare two lines. */
  readonly key: string;
}

/**
 * The prefix of the key of a line that is closed by a newline, and the
 * prefix of the key of a line that is not.
 *
 * The state of the newline is a part of the key: two lines are the same
 * only when their text and their state are the same. The prefix makes the
 * key of a line different from the key of any other text, whatever the
 * content of the file.
 */
const CLOSED_LINE_KEY = '1';
const OPEN_LINE_KEY = '0';

/** Build the lines of a content, with the keys of the comparison. */
function comparedLines(content: SplitContent): ComparedLine[] {
  const last = content.lines.length - 1;

  return content.lines.map((text, index) => ({
    text,
    key:
      index === last && !content.endsWithNewline
        ? `${OPEN_LINE_KEY}${text}`
        : `${CLOSED_LINE_KEY}${text}`,
  }));
}

interface DiffStep {
  readonly kind: DiffLineKind;
  readonly text: string;
  readonly oldNumber?: number;
  readonly newNumber?: number;
  /** True when the line is not closed by a newline. */
  readonly noNewline?: boolean;
}

/**
 * Build the list of the steps that turn the old lines into the new ones.
 */
function diffLines(
  oldLines: readonly ComparedLine[],
  newLines: readonly ComparedLine[],
  oldEndsWithNewline: boolean,
  newEndsWithNewline: boolean
): DiffStep[] {
  // The common beginning and the common end are found first: the table of
  // the longest common subsequence is then computed on the part that really
  // changed, which is usually small.
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix]?.key === newLines[prefix]?.key
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix]?.key === newLines[newLines.length - 1 - suffix]?.key
  ) {
    suffix += 1;
  }

  const oldMiddle = oldLines.slice(prefix, oldLines.length - suffix);
  const newMiddle = newLines.slice(prefix, newLines.length - suffix);

  const steps: DiffStep[] = [];
  for (let i = 0; i < prefix; i += 1) {
    const text = oldLines[i]?.text ?? '';
    steps.push({ kind: 'context', text, oldNumber: i + 1, newNumber: i + 1 });
  }

  // The steps are appended one by one: a spread of a hundred thousand
  // arguments exceeds the limit of the runtime.
  for (const step of diffMiddle(oldMiddle, newMiddle, prefix)) {
    steps.push(step);
  }

  for (let i = 0; i < suffix; i += 1) {
    const oldIndex = oldLines.length - suffix + i;
    const newIndex = newLines.length - suffix + i;
    const text = oldLines[oldIndex]?.text ?? '';
    steps.push({ kind: 'context', text, oldNumber: oldIndex + 1, newNumber: newIndex + 1 });
  }

  return markMissingNewline(steps, oldEndsWithNewline, newEndsWithNewline);
}

/**
 * Mark the last line of the sides that are not closed by a newline.
 *
 * The unified format writes `\ No newline at end of file` under the last
 * line of the side that misses the newline. The marker belongs to the line
 * of that side, wherever the line is in the change: it can be a line that
 * did not change.
 */
function markMissingNewline(
  steps: readonly DiffStep[],
  oldEndsWithNewline: boolean,
  newEndsWithNewline: boolean
): DiffStep[] {
  if (oldEndsWithNewline && newEndsWithNewline) {
    return [...steps];
  }

  let lastOld = -1;
  let lastNew = -1;
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    if (!step) continue;
    if (step.oldNumber !== undefined) lastOld = index;
    if (step.newNumber !== undefined) lastNew = index;
  }

  const marked = [...steps];
  if (!oldEndsWithNewline && lastOld >= 0) {
    const step = marked[lastOld];
    if (step) marked[lastOld] = { ...step, noNewline: true };
  }
  if (!newEndsWithNewline && lastNew >= 0) {
    const step = marked[lastNew];
    if (step) marked[lastNew] = { ...step, noNewline: true };
  }

  return marked;
}

/** Compare the parts of the files that differ. */
function diffMiddle(
  oldLines: readonly ComparedLine[],
  newLines: readonly ComparedLine[],
  offset: number
): DiffStep[] {
  if (oldLines.length === 0 && newLines.length === 0) {
    return [];
  }

  if (oldLines.length === 0 || newLines.length === 0) {
    const steps: DiffStep[] = [];
    oldLines.forEach((line, index) => {
      steps.push({ kind: 'removed', text: line.text, oldNumber: offset + index + 1 });
    });
    newLines.forEach((line, index) => {
      steps.push({ kind: 'added', text: line.text, newNumber: offset + index + 1 });
    });
    return steps;
  }

  if (oldLines.length * newLines.length > MAX_LCS_CELLS) {
    // The files are too different, or too large, for the exact comparison:
    // every old line is reported as removed and every new line as added.
    const steps: DiffStep[] = [];
    oldLines.forEach((line, index) => {
      steps.push({ kind: 'removed', text: line.text, oldNumber: offset + index + 1 });
    });
    newLines.forEach((line, index) => {
      steps.push({ kind: 'added', text: line.text, newNumber: offset + index + 1 });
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
  oldLines: readonly ComparedLine[],
  newLines: readonly ComparedLine[],
  offset: number
): DiffStep[] {
  const rows = oldLines.length + 1;
  const columns = newLines.length + 1;
  const table = new Uint32Array(rows * columns);

  for (let i = oldLines.length - 1; i >= 0; i -= 1) {
    for (let j = newLines.length - 1; j >= 0; j -= 1) {
      const index = i * columns + j;
      if (oldLines[i]?.key === newLines[j]?.key) {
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
    if (oldLines[i]?.key === newLines[j]?.key) {
      steps.push({
        kind: 'context',
        text: oldLines[i]?.text ?? '',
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
      steps.push({
        kind: 'removed',
        text: oldLines[i]?.text ?? '',
        oldNumber: offset + i + 1,
      });
      i += 1;
    } else {
      steps.push({
        kind: 'added',
        text: newLines[j]?.text ?? '',
        newNumber: offset + j + 1,
      });
      j += 1;
    }
  }

  while (i < oldLines.length) {
    steps.push({
      kind: 'removed',
      text: oldLines[i]?.text ?? '',
      oldNumber: offset + i + 1,
    });
    i += 1;
  }

  while (j < newLines.length) {
    steps.push({
      kind: 'added',
      text: newLines[j]?.text ?? '',
      newNumber: offset + j + 1,
    });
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
 *
 * The position of a hunk is the position of its first line. When the hunk
 * has no line on a side — a pure insertion or a pure deletion — its position
 * is the line before the change, as the unified format requires (`-2,0` for
 * an insertion after the second line).
 */
function buildHunks(steps: readonly DiffStep[], context: number): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let index = 0;

  // The number of lines that were read on each side before each step: the
  // position of a hunk that has no line on a side is the number of the lines
  // that were read before it.
  const oldBefore = countLinesBefore(steps, 'oldNumber');
  const newBefore = countLinesBefore(steps, 'newNumber');

  while (index < steps.length) {
    const step = steps[index];
    if (!step) {
      index += 1;
      continue;
    }

    if (step.kind === 'context') {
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
      oldStart: firstNumber(lines, 'oldNumber') ?? oldBefore[start] ?? 0,
      oldCount: lines.filter((line) => line.oldNumber !== undefined).length,
      newStart: firstNumber(lines, 'newNumber') ?? newBefore[start] ?? 0,
      newCount: lines.filter((line) => line.newNumber !== undefined).length,
      lines,
    });

    index = stop;
  }

  return hunks;
}

/**
 * The number of lines that were read on a side before each step.
 *
 * The value at the index of a step is the number of lines that the side
 * holds before this step: it is the position of an insertion or of a
 * deletion that has no line of its own.
 */
function countLinesBefore(steps: readonly DiffStep[], key: 'oldNumber' | 'newNumber'): number[] {
  const counts: number[] = [];
  let count = 0;

  for (const step of steps) {
    counts.push(count);
    if (step[key] !== undefined) {
      count += 1;
    }
  }

  return counts;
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

/** Index of the last changed step of a range. */
function lastChangedIndex(steps: readonly DiffStep[], from: number, to: number): number {
  for (let index = to - 1; index >= from; index -= 1) {
    if (steps[index]?.kind !== 'context') {
      return index;
    }
  }
  return from;
}
