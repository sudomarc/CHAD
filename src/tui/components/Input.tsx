/**
 * Input component: single-line prompt with cursor editing, history and
 * slash command completion.
 *
 * The editing is implemented locally (instead of relying on a third party
 * text input) so that submissions are unambiguous: Enter submits, pasted
 * text with a trailing newline submits, and the cursor stays predictable.
 */

import { Box, Text, useInput } from 'ink';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SLASH_COMMANDS } from '../commands.js';

interface InputProps {
  readonly onSubmit: (text: string) => void;
  readonly disabled?: boolean;
  readonly placeholder?: string;
  readonly history?: readonly string[];
  /** Message shown when the input is disabled; the default reports a turn. */
  readonly disabledMessage?: string;
}

/** The text of the input and the position of the cursor in it. */
interface InputState {
  readonly value: string;
  readonly cursor: number;
}

const EMPTY_STATE: InputState = { value: '', cursor: 0 };

export function Input({
  onSubmit,
  disabled = false,
  placeholder,
  history = [],
  disabledMessage,
}: InputProps) {
  const [state, setState] = useState<InputState>(EMPTY_STATE);
  const [historyIndex, setHistoryIndex] = useState(-1);

  /**
   * The current text, kept outside of the state of React.
   *
   * The handler of the keyboard is registered again at every render, and a
   * text that is typed quickly can arrive before the render that follows a
   * submit. The handler would then work on the value of the previous
   * render: the text would be appended to a line that was already sent.
   * The reference always holds the last value.
   */
  const stateRef = useRef<InputState>(EMPTY_STATE);

  /** Apply a new state, and remember it for the next keystroke. */
  const apply = useCallback((next: InputState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  // Reset the history cursor whenever the input is cleared.
  useEffect(() => {
    if (state.value === '') {
      setHistoryIndex(-1);
    }
  }, [state.value]);

  const submit = useCallback(
    (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed || disabled) {
        return;
      }
      onSubmit(trimmed);
      apply(EMPTY_STATE);
      setHistoryIndex(-1);
    },
    [apply, disabled, onSubmit]
  );

  useInput(
    (input, key) => {
      if (disabled) {
        return;
      }

      // The current state is read from the reference: the handler can be
      // the one of the previous render.
      const current = stateRef.current;

      // Enter: a carriage return (terminals) or a line feed (some emulators,
      // pasted text).
      if (key.return || input === '\r' || input === '\n') {
        submit(current.value);
        return;
      }

      // Pasted text containing a newline: keep the first line and submit it.
      if (input.length > 1 && /[\r\n]/.test(input)) {
        const [first = '', ...rest] = input.split(/[\r\n]+/);
        const merged =
          current.value.slice(0, current.cursor) + first + current.value.slice(current.cursor);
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
          apply({ value: entry, cursor: entry.length });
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
        apply({ value: entry ?? '', cursor: entry?.length ?? 0 });
        return;
      }

      // Cursor movement.
      if (key.leftArrow) {
        apply({ value: current.value, cursor: Math.max(0, current.cursor - 1) });
        return;
      }

      if (key.rightArrow) {
        apply({
          value: current.value,
          cursor: Math.min(current.value.length, current.cursor + 1),
        });
        return;
      }

      // Deletion.
      if (key.backspace || key.delete) {
        if (current.cursor === 0) {
          return;
        }
        apply({
          value: current.value.slice(0, current.cursor - 1) + current.value.slice(current.cursor),
          cursor: current.cursor - 1,
        });
        return;
      }

      // Escape clears the current line.
      if (key.escape) {
        apply(EMPTY_STATE);
        return;
      }

      // Tab completes a slash command.
      if (key.tab) {
        const completion = completeSlashCommand(current.value);
        if (completion !== undefined) {
          apply({ value: completion, cursor: completion.length });
        }
        return;
      }

      // Regular character insertion.
      if (input.length > 0 && !key.ctrl && !key.meta) {
        apply({
          value:
            current.value.slice(0, current.cursor) + input + current.value.slice(current.cursor),
          cursor: current.cursor + input.length,
        });
      }
    },
    { isActive: !disabled }
  );

  const showSuggestions = state.value.startsWith('/') && !state.value.includes(' ');
  const suggestions = showSuggestions
    ? SLASH_COMMANDS.filter((command) =>
        command.name.startsWith(state.value.slice(1).toLowerCase())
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
        {state.value.length === 0 ? (
          <Text dimColor>{placeholder ?? 'Type a task and press Enter…'}</Text>
        ) : (
          <Text>
            {state.value.slice(0, state.cursor)}
            <Text inverse>{state.value[state.cursor] ?? ' '}</Text>
            {state.value.slice(state.cursor + 1)}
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
