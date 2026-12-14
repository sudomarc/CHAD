/**
 * Transcript component: renders the conversation history.
 */

import { Box, Text } from 'ink';
import type { TranscriptEntry } from '../types.js';
import { DiffView } from './DiffView.js';

interface TranscriptProps {
  readonly entries: readonly TranscriptEntry[];
  readonly maxOutputPreview?: number;
  /** Whether the changes of the file tools are shown. */
  readonly showDiffs?: boolean;
}

const TOOL_STATUS_LABEL: Record<'pending' | 'ok' | 'error' | 'denied', string> = {
  pending: 'running',
  ok: 'ok',
  error: 'failed',
  denied: 'denied',
};

export function Transcript({
  entries,
  maxOutputPreview = 600,
  showDiffs = false,
}: TranscriptProps) {
  if (entries.length === 0) {
    return (
      <Box paddingX={1} paddingY={1}>
        <Text dimColor>CHAD is ready. Type a task and press Enter, or /help for commands.</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" paddingX={1}>
      {entries.map((entry) => (
        <TranscriptEntryView
          key={entry.id}
          entry={entry}
          maxOutputPreview={maxOutputPreview}
          showDiffs={showDiffs}
        />
      ))}
    </Box>
  );
}

function TranscriptEntryView({
  entry,
  maxOutputPreview,
  showDiffs,
}: {
  entry: TranscriptEntry;
  maxOutputPreview: number;
  showDiffs: boolean;
}) {
  switch (entry.kind) {
    case 'user':
      return (
        <Box marginBottom={1} flexDirection="column">
          <Text color="cyan" bold>
            {'> '}
            {entry.content}
          </Text>
        </Box>
      );

    case 'assistant':
      return (
        <Box marginBottom={1} flexDirection="column">
          <Text color="green">{entry.content}</Text>
          {entry.streaming ? <Text dimColor>streaming…</Text> : null}
        </Box>
      );

    case 'system':
      return (
        <Box marginBottom={1} flexDirection="column">
          <Text color="yellow" dimColor>
            {entry.content}
          </Text>
        </Box>
      );

    case 'error':
      return (
        <Box marginBottom={1} flexDirection="column">
          <Text color="red" bold>
            Error: {entry.content}
          </Text>
        </Box>
      );

    case 'tool': {
      const statusColor =
        entry.status === 'ok' ? 'green' : entry.status === 'pending' ? 'yellow' : 'red';
      const output = entry.output ? truncate(entry.output, maxOutputPreview) : undefined;

      return (
        <Box
          marginBottom={1}
          flexDirection="column"
          borderStyle="round"
          borderColor={statusColor}
          paddingX={1}
        >
          <Text color={statusColor} bold>
            {TOOL_STATUS_LABEL[entry.status]} · {entry.tool}
          </Text>
          <Text dimColor>args: {formatArguments(entry.args)}</Text>
          {entry.durationMs !== undefined ? (
            <Text dimColor>duration: {entry.durationMs}ms</Text>
          ) : null}
          {output ? <Text>{output}</Text> : null}
          {entry.error ? <Text color="red">{entry.error}</Text> : null}
          {entry.diff ? <DiffView diff={entry.diff} expanded={showDiffs} /> : null}
        </Box>
      );
    }
  }
}

function formatArguments(args: Readonly<Record<string, unknown>>): string {
  try {
    const json = JSON.stringify(args);
    return json && json !== '{}' ? json : '(none)';
  } catch {
    return '(unserialisable)';
  }
}

function truncate(value: string, limit: number): string {
  if (value.length <= limit) {
    return value;
  }
  return `${value.slice(0, limit)}\n…[truncated ${value.length - limit} characters]`;
}
