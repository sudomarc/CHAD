/**
 * Provider selector: lets the user pick a provider from the registry.
 *
 * The list shows the providers that can be built, the one that is currently
 * used and whether a credential is already available for them.
 */

import { Box, Text, useInput } from 'ink';
import SelectInput from 'ink-select-input';

export interface ProviderEntry {
  readonly name: string;
  /** Whether a credential is available for this provider. */
  readonly hasKey: boolean;
  /** Whether the provider is the one currently used. */
  readonly current: boolean;
}

interface ProviderSelectorProps {
  readonly providers: readonly ProviderEntry[];
  readonly onSelect: (provider: string) => void;
  readonly onCancel: () => void;
  readonly isFocused?: boolean;
}

export function ProviderSelector({
  providers,
  onSelect,
  onCancel,
  isFocused = true,
}: ProviderSelectorProps) {
  useInput(
    (_input, key) => {
      if (key.escape) {
        onCancel();
      }
    },
    { isActive: isFocused }
  );

  const items = providers.map((provider) => ({
    key: provider.name,
    label: describe(provider),
    value: provider.name,
  }));

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1} marginX={1}>
      <Text color="cyan" bold>
        Select a provider
      </Text>
      {items.length === 0 ? (
        <Text dimColor>No provider available.</Text>
      ) : (
        <SelectInput
          items={items}
          isFocused={isFocused}
          limit={10}
          onSelect={(item) => onSelect(item.value)}
        />
      )}
      <Text dimColor>Esc cancels.</Text>
    </Box>
  );
}

/** The label of a provider in the list. */
function describe(provider: ProviderEntry): string {
  const marks: string[] = [];

  if (provider.current) {
    marks.push('current');
  }
  marks.push(provider.hasKey ? 'key saved' : 'no key');

  return `${provider.name} · ${marks.join(' · ')}`;
}
