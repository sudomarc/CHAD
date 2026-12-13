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
