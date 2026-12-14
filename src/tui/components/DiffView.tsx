/**
 * Diff view: renders the change a file tool made.
 *
 * The view is collapsed by default: the transcript shows how many lines
 * changed, and the user opens the change when they want to read it. A
 * change that is too large is cut with an explicit marker: the view never
 * grows without a limit.
 */

import { Box, Text } from 'ink';
import { useMemo } from 'react';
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
  // The diff is computed once per content: the transcript is redrawn at
  // every chunk of the answer of the model, and the computation of the
  // difference of two files is not free.
  const fileDiff = useMemo(
    () => computeFileDiff(diff.path, diff.before, diff.after, { maxLines }),
    [diff.path, diff.before, diff.after, maxLines]
  );

  if (diff.beforeUnavailable) {
    // The content before the change could not be read: the change cannot be
    // shown, and the user must know why.
    return (
      <Box flexDirection="column" marginTop={1}>
        <Text dimColor>diff: {diff.path} · the previous content could not be read</Text>
        <Text color="yellow">…[the change is not shown: the file could not be read]</Text>
      </Box>
    );
  }

  if (fileDiff.added === 0 && fileDiff.removed === 0) {
    // The content did not change. The view is kept when the content was
    // cut: the user must know that the view is not the whole file.
    if (!diff.truncated) {
      return null;
    }

    return (
      <Box flexDirection="column" marginTop={1}>
        <Text dimColor>diff: {diff.path} · the visible part did not change</Text>
        <Text color="yellow">
          …[the content of the file was truncated: the diff is not the whole file]
        </Text>
      </Box>
    );
  }

  if (!expanded) {
    return (
      <Box flexDirection="column" marginTop={1}>
        <Text dimColor>
          diff: {fileDiff.path} · +{fileDiff.added} -{fileDiff.removed} (ctrl+d to open)
        </Text>
        {diff.truncated ? (
          <Text color="yellow">
            …[the content of the file was truncated: the diff is not the whole file]
          </Text>
        ) : null}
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
      return (
        <Box flexDirection="column">
          <Text color="green">+{text}</Text>
          {line.noNewline ? <Text dimColor>\ No newline at end of file</Text> : null}
        </Box>
      );
    case 'removed':
      return (
        <Box flexDirection="column">
          <Text color="red">-{text}</Text>
          {line.noNewline ? <Text dimColor>\ No newline at end of file</Text> : null}
        </Box>
      );
    default:
      return (
        <Box flexDirection="column">
          <Text dimColor> {text}</Text>
          {line.noNewline ? <Text dimColor>\ No newline at end of file</Text> : null}
        </Box>
      );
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

/** Cut a line that is too long, with an explicit marker. */
function truncateLine(value: string, limit: number): string {
  if (value.length <= limit) {
    return value;
  }
  return `${value.slice(0, limit)}…[${value.length - limit} more characters]`;
}
