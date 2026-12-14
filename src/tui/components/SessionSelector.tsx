/**
 * Session selector: lets the user pick a recorded session, or a task of a
 * recorded session.
 *
 * The component is generic: the same list serves the sessions and their
 * tasks, so the interface behaves the same in the two steps.
 */

import { Box, Text, useInput } from 'ink';
import SelectInput from 'ink-select-input';

export interface SessionListItem {
  readonly id: string;
  /** The primary text of the line. */
  readonly label: string;
  /** The secondary text of the line. */
  readonly detail?: string;
}

interface SessionSelectorProps {
  readonly title: string;
  readonly items: readonly SessionListItem[];
  readonly onSelect: (id: string) => void;
  readonly onCancel: () => void;
  readonly isFocused?: boolean;
  /** What the list shows when it is empty. */
  readonly emptyMessage?: string;
}

export function SessionSelector({
  title,
  items,
  onSelect,
  onCancel,
  isFocused = true,
  emptyMessage = 'Nothing recorded yet.',
}: SessionSelectorProps) {
  useInput(
    (_input, key) => {
      if (key.escape) {
        onCancel();
      }
    },
    { isActive: isFocused }
  );

  const entries = items.map((item) => ({
    key: item.id,
    label: item.detail ? `${item.label} · ${item.detail}` : item.label,
    value: item.id,
  }));

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1} marginX={1}>
      <Text color="cyan" bold>
        {title}
      </Text>
      {entries.length === 0 ? (
        <Text dimColor>{emptyMessage}</Text>
      ) : (
        <SelectInput
          items={entries}
          isFocused={isFocused}
          limit={10}
          onSelect={(item) => onSelect(item.value)}
        />
      )}
      <Text dimColor>Esc cancels.</Text>
    </Box>
  );
}
