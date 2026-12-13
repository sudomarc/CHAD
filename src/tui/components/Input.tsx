/**
 * Input component: single-line prompt with cursor editing, history and
 * slash command completion.
 *
 * The editing is implemented locally (instead of relying on a third party
 * text input) so that submissions are unambiguous: Enter submits, pasted
 * text with a trailing newline submits, and the cursor stays predictable.
 */

import { Box, Text, useInput } from 'ink';
import { useCallback, useEffect, useState } from 'react';
import { SLASH_COMMANDS } from '../commands.js';

interface InputProps {
  readonly onSubmit: (text: string) => void;
  readonly disabled?: boolean;
  readonly placeholder?: string;
  readonly history?: readonly string[];
  /** Message shown when the input is disabled; the default reports a turn. */
  readonly disabledMessage?: string;
}

export function Input({
  onSubmit,
  disabled = false,
  placeholder,
  history = [],
  disabledMessage,
}: InputProps) {
  const [value, setValue] = useState('');
  const [cursor, setCursor] = useState(0);
  const [historyIndex, setHistoryIndex] = useState(-1);

  // Reset the history cursor whenever the input is cleared.
  useEffect(() => {
    if (value === '') {
      setHistoryIndex(-1);
    }
  }, [value]);

  const submit = useCallback(
    (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed || disabled) {
        return;
      }
      onSubmit(trimmed);
      setValue('');
      setCursor(0);
      setHistoryIndex(-1);
    },
    [disabled, onSubmit]
  );

  useInput(
    (input, key) => {
      if (disabled) {
        return;
      }

      // Enter: a carriage return (terminals) or a line feed (some emulators,
      // pasted text).
      if (key.return || input === '\r' || input === '\n') {
        submit(value);
        return;
      }

      // Pasted text containing a newline: keep the first line and submit it.
      if (input.length > 1 && /[\r\n]/.test(input)) {
        const [first = '', ...rest] = input.split(/[\r\n]+/);
        const merged = value.slice(0, cursor) + first + value.slice(cursor);
        const remainder = rest.join(' ').trim();
        submit(remainder.length > 0 ? `${merged} ${remainder}` : merged);
        return;
      }

      // History navigation.
      if (key.upArrow) {
        if (history.length === 0) {
          return;
        }
        const nextIndex = Math.min(historyIndex + 1, history.length - 1);
        const entry = history[nextIndex];
        if (entry !== undefined) {
          setHistoryIndex(nextIndex);
          setValue(entry);
          setCursor(entry.length);
        }
        return;
      }

      if (key.downArrow) {
        if (historyIndex < 0) {
          return;
        }
        const nextIndex = historyIndex - 1;
        setHistoryIndex(nextIndex);
        const entry = nextIndex < 0 ? undefined : history[nextIndex];
        setValue(entry ?? '');
        setCursor(entry?.length ?? 0);
        return;
      }

      // Cursor movement.
      if (key.leftArrow) {
        setCursor((current) => Math.max(0, current - 1));
        return;
      }

      if (key.rightArrow) {
        setCursor((current) => Math.min(value.length, current + 1));
        return;
      }

      // Deletion.
      if (key.backspace || key.delete) {
        if (cursor === 0) {
          return;
        }
        setValue(value.slice(0, cursor - 1) + value.slice(cursor));
        setCursor(cursor - 1);
        return;
      }

      // Escape clears the current line.
      if (key.escape) {
        setValue('');
        setCursor(0);
        return;
      }

      // Tab completes a slash command.
      if (key.tab) {
        const completion = completeSlashCommand(value);
        if (completion !== undefined) {
          setValue(completion);
          setCursor(completion.length);
        }
        return;
      }

      // Regular character insertion.
      if (input.length > 0 && !key.ctrl && !key.meta) {
        setValue(value.slice(0, cursor) + input + value.slice(cursor));
        setCursor(cursor + input.length);
      }
    },
    { isActive: !disabled }
  );

  const showSuggestions = value.startsWith('/') && !value.includes(' ');
  const suggestions = showSuggestions
    ? SLASH_COMMANDS.filter((command) =>
        command.name.startsWith(value.slice(1).toLowerCase())
      ).slice(0, 6)
    : [];

  return (
    <Box flexDirection="column" paddingX={1}>
      {suggestions.length > 0 ? (
        <Box flexDirection="column" marginBottom={1}>
          {suggestions.map((command) => (
            <Text key={command.name} color="cyan">
              {command.usage} <Text dimColor>{command.description}</Text>
            </Text>
          ))}
        </Box>
      ) : null}
      <Box>
        <Text color="cyan" bold>
          {'> '}
        </Text>
        {value.length === 0 ? (
          <Text dimColor>{placeholder ?? 'Type a task and press Enter…'}</Text>
        ) : (
          <Text>
            {value.slice(0, cursor)}
            <Text inverse>{value[cursor] ?? ' '}</Text>
            {value.slice(cursor + 1)}
          </Text>
        )}
      </Box>
      {disabled ? (
        <Text dimColor>{disabledMessage ?? 'Working… (Esc cancels the current turn)'}</Text>
      ) : null}
    </Box>
  );
}

/** Complete a partial slash command, if exactly one candidate matches. */
function completeSlashCommand(value: string): string | undefined {
  if (!value.startsWith('/') || value.includes(' ')) {
    return undefined;
  }

  const prefix = value.slice(1).toLowerCase();
  const matches = SLASH_COMMANDS.filter((command) => command.name.startsWith(prefix));

  if (matches.length === 1) {
    const match = matches[0];
    return match ? `/${match.name} ` : undefined;
  }

  return undefined;
}
