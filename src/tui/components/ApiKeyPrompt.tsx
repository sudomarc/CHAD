/**
 * API key prompt: asks for the credential of a provider.
 *
 * The key is never echoed: only a mask is shown, so the key cannot be read
 * from the screen, from a recording of the session or from the scrollback
 * of the terminal.
 */

import { Box, Text, useInput } from 'ink';
import { useState } from 'react';

interface ApiKeyPromptProps {
  readonly provider: string;
  /** Where the key will be stored; shown to the user. */
  readonly storagePath: string;
  readonly onSubmit: (apiKey: string) => void;
  readonly onCancel: () => void;
  readonly isFocused?: boolean;
}

export function ApiKeyPrompt({
  provider,
  storagePath,
  onSubmit,
  onCancel,
  isFocused = true,
}: ApiKeyPromptProps) {
  const [value, setValue] = useState('');

  useInput(
    (input, key) => {
      if (!isFocused) {
        return;
      }

      if (key.escape) {
        onCancel();
        return;
      }

      // Pasted text containing a newline: keep the first line and submit it.
      if (input.length > 1 && /[\r\n]/.test(input)) {
        const [first = ''] = input.split(/[\r\n]+/);
        submit(value + first);
        return;
      }

      if (key.return || input === '\r' || input === '\n') {
        submit(value);
        return;
      }

      if (key.backspace || key.delete) {
        setValue(value.slice(0, -1));
        return;
      }

      if (input.length > 0 && !key.ctrl && !key.meta) {
        setValue(value + input);
      }
    },
    { isActive: isFocused }
  );

  /** Send the key when it is not empty. */
  function submit(raw: string): void {
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      onSubmit(trimmed);
    }
  }

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1} marginX={1}>
      <Text color="yellow" bold>
        API key for {provider}
      </Text>
      <Text dimColor>The key is written to {storagePath} (readable by you only).</Text>
      <Box>
        <Text color="yellow" bold>
          {'> '}
        </Text>
        <Text>{'•'.repeat(value.length)}</Text>
        <Text inverse> </Text>
      </Box>
      <Text dimColor>Enter confirms, Esc cancels. The key is never shown again.</Text>
    </Box>
  );
}
