/**
 * Permission prompt: modal asking the user to approve a tool call.
 */

import { Box, Text, useInput } from 'ink';
import type { PermissionRequest, PermissionResolution } from '../types.js';

interface PermissionPromptProps {
  readonly request: PermissionRequest;
  readonly onDecision: (resolution: PermissionResolution) => void;
}

export function PermissionPrompt({ request, onDecision }: PermissionPromptProps) {
  useInput((input, key) => {
    if (key.escape) {
      onDecision('deny');
      return;
    }
    if (input === 'y' || input === 'Y') {
      onDecision('allow');
      return;
    }
    if (input === 'n' || input === 'N') {
      onDecision('deny');
    }
  });

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="yellow"
      paddingX={1}
      marginX={1}
      marginBottom={1}
    >
      <Text color="yellow" bold>
        Permission required · {request.tool} ({request.risk})
      </Text>
      <Text dimColor>arguments:</Text>
      <Text>{formatArguments(request.arguments)}</Text>
      <Text dimColor>
        Press <Text color="green">y</Text> to allow, <Text color="red">n</Text> or{' '}
        <Text color="red">Esc</Text> to deny.
      </Text>
    </Box>
  );
}

function formatArguments(args: Readonly<Record<string, unknown>>): string {
  try {
    const json = JSON.stringify(args, null, 2);
    return json && json !== '{}' ? json : '(none)';
  } catch {
    return '(unserialisable)';
  }
}
