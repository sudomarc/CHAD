/**
 * Diff view: renders the change a file tool made.
 *
 * The view is collapsed by default: the transcript shows how many lines
 * changed, and the user opens the change when they want to read it. A
 * change that is too large is cut with an explicit marker: the view never
 * grows without a limit.
 */

import { Box, Text } from 'ink';
import type { ToolDiff } from '../../domain/contracts.js';
import { computeFileDiff } from '../../runtime/tools/diff.js';
import type { DiffHunk, DiffLine } from '../../runtime/tools/diff.js';

interface DiffViewProps {
  readonly diff: ToolDiff;
  /** Whether the changed lines are shown. */
  readonly expanded?: boolean;
  /** Maximum number of lines of the rendered diff. */
  readonly maxLines?: number;
  /** Maximum length of a rendered line. */
  readonly maxLineLength?: number;
}

const DEFAULT_MAX_LINES = 200;
const DEFAULT_MAX_LINE_LENGTH = 200;

export function DiffView({
  diff,
  expanded = false,
  maxLines = DEFAULT_MAX_LINES,
  maxLineLength = DEFAULT_MAX_LINE_LENGTH,
}: DiffViewProps) {
  const fileDiff = computeFileDiff(diff.path, diff.before, diff.after, { maxLines });

  if (fileDiff.added === 0 && fileDiff.removed === 0) {
    // The content did not change: there is nothing to show.
    return null;
  }

  if (!expanded) {
    return (
      <Box flexDirection="column" marginTop={1}>
        <Text dimColor>
          diff: {fileDiff.path} · +{fileDiff.added} -{fileDiff.removed} (ctrl+d to open)
        </Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text dimColor>
        diff: {fileDiff.path} · +{fileDiff.added} -{fileDiff.removed} (ctrl+d to close)
      </Text>
      {fileDiff.hunks.map((hunk) => (
        <HunkView
          key={`hunk-${hunk.oldStart}-${hunk.newStart}`}
          hunk={hunk}
          maxLineLength={maxLineLength}
        />
      ))}
      {fileDiff.truncated ? (
        <Text color="yellow">…[diff truncated: {fileDiff.omittedLines} more line(s)]</Text>
      ) : null}
      {diff.truncated ? (
        <Text color="yellow">
          …[the content of the file was truncated: the diff is not the whole file]
        </Text>
      ) : null}
    </Box>
  );
}

function HunkView({
  hunk,
  maxLineLength,
}: {
  readonly hunk: DiffHunk;
  readonly maxLineLength: number;
}) {
  return (
    <Box flexDirection="column">
      <Text dimColor>
        @@ -{hunk.oldStart},{hunk.oldCount} +{hunk.newStart},{hunk.newCount} @@
      </Text>
      {hunk.lines.map((line) => (
        <DiffLineView key={lineKey(line)} line={line} maxLineLength={maxLineLength} />
      ))}
    </Box>
  );
}

/**
 * Render a line of a unified diff.
 *
 * The markers are the ones of the unified format: a space for the lines
 * that did not change, a minus for the removed ones and a plus for the
 * added ones.
 */
function DiffLineView({
  line,
  maxLineLength,
}: {
  readonly line: DiffLine;
  readonly maxLineLength: number;
}) {
  const text = truncateLine(line.text, maxLineLength);

  switch (line.kind) {
    case 'added':
      return <Text color="green">+{text}</Text>;
    case 'removed':
      return <Text color="red">-{text}</Text>;
    default:
      return <Text dimColor> {text}</Text>;
  }
}

/**
 * A key that identifies a line of a hunk.
 *
 * The number of the line is unique in a hunk: a line of the old file is
 * either kept or removed, and a line of the new file is either kept or
 * added.
 */
function lineKey(line: DiffLine): string {
  if (line.kind === 'added') {
    return `added-${line.newNumber ?? 0}`;
  }
  if (line.kind === 'removed') {
    return `removed-${line.oldNumber ?? 0}`;
  }
  return `context-${line.oldNumber ?? 0}`;
}

/** Cut a line that is too long, with an explicit marker. */ function truncateLine(
  value: string,
  limit: number
): string {
  if (value.length <= limit) {
    return value;
  }
  return `${value.slice(0, limit)}…[${value.length - limit} more characters]`;
}
