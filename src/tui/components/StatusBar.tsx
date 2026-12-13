/**
 * Status bar: provider, model, permission mode and budget counters.
 */

import { Box, Text } from 'ink';
import type { Activity, BudgetState } from '../types.js';
import { Spinner } from './Spinner.js';

interface StatusBarProps {
  readonly provider: string;
  readonly model?: string;
  readonly activity: Activity;
  readonly budget: BudgetState;
  readonly permissionMode?: 'ask' | 'allow-once' | 'deny';
}

export function StatusBar({
  provider,
  model,
  activity,
  budget,
  permissionMode = 'ask',
}: StatusBarProps) {
  const color = activityColor(activity);

  return (
    <Box flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1}>
      <Box>
        <Box marginRight={2}>
          <Text color={color}>{activity === 'idle' ? '●' : <Spinner color={color} />}</Text>
        </Box>
        <Box marginRight={2}>
          <Text dimColor>provider</Text>
          <Text color="cyan" bold>
            {' '}
            {provider}
          </Text>
        </Box>
        <Box marginRight={2}>
          <Text dimColor>model</Text>
          <Text color="cyan" bold>
            {' '}
            {model ?? '(default)'}
          </Text>
        </Box>
        <Box>
          <Text dimColor>permissions</Text>
          <Text color={permissionMode === 'ask' ? 'yellow' : 'green'} bold>
            {' '}
            {permissionMode}
          </Text>
        </Box>
      </Box>
      <Box>
        <Text dimColor>
          iterations {budget.iterations.used}/{budget.iterations.total} · requests{' '}
          {budget.requests.used}/{budget.requests.total} · tools {budget.toolCalls.used}/
          {budget.toolCalls.total}
        </Text>
      </Box>
    </Box>
  );
}

function activityColor(activity: Activity): string {
  switch (activity) {
    case 'thinking':
      return 'cyan';
    case 'tool':
      return 'yellow';
    case 'streaming':
      return 'green';
    default:
      return 'gray';
  }
}
