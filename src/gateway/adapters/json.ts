/**
 * Shared JSON helpers for provider adapters.
 */

/**
 * Parse a JSON object fragment. Streaming providers deliver tool arguments as
 * fragments that are only valid once concatenated, so this helper never
 * throws: malformed or non-object payloads resolve to an empty object.
 */
export function parseJsonObject(text: string | undefined | null): Record<string, unknown> {
  if (!text || !text.trim()) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

/**
 * Parse a JSON object fragment and report malformed input.
 *
 * `undefined` means the text is not a JSON object. The caller can then
 * refuse the tool call instead of running it with empty arguments.
 */
export function parseJsonObjectStrict(
  text: string | undefined | null
): Record<string, unknown> | undefined {
  if (!text || !text.trim()) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}
