/**
 * Model selector: lets the user pick a model from a provider catalogue.
 */

import { Box, Text, useInput } from 'ink';
import SelectInput from 'ink-select-input';
import type { CatalogModel } from '../../gateway/contracts.js';

interface ModelSelectorProps {
  readonly models: readonly CatalogModel[];
  readonly onSelect: (model: CatalogModel) => void;
  readonly onCancel: () => void;
  readonly isFocused?: boolean;
}

export function ModelSelector({
  models,
  onSelect,
  onCancel,
  isFocused = true,
}: ModelSelectorProps) {
  useInput(
    (_input, key) => {
      if (key.escape) {
        onCancel();
      }
    },
    { isActive: isFocused }
  );

  const items = models.map((model) => ({
    key: model.id,
    label: `${model.name} · ${priceLabel(model)}`,
    value: model,
  }));

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1} marginX={1}>
      <Text color="cyan" bold>
        Select a model
      </Text>
      {items.length === 0 ? (
        <Text dimColor>No models available for this provider.</Text>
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

function priceLabel(model: CatalogModel): string {
  switch (model.priceStatus) {
    case 'free':
      return 'FREE';
    case 'paid':
      return 'PAID';
    default:
      return 'UNKNOWN';
  }
}
