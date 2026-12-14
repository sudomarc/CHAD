/**
 * Secret redaction.
 *
 * A provider can repeat a key in the body of its error, and a tool can print
 * a value that looks like a secret. The text is redacted before it is
 * displayed or written to a log, so a key never ends up in the terminal, in a
 * session history or in a journal.
 *
 * The patterns target credential-shaped values, not natural language. The
 * redaction is deterministic and stateless.
 */

/** The text that replaces a secret. */
export const REDACTED = '[REDACTED]';

/**
 * The patterns of the values that look like a secret.
 *
 * They are the same as the ones of the Python implementation: a key that is
 * named, a bearer token, and the well-known prefixes of the tokens.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(api[_-]?key|secret[_-]?key|access[_-]?token|password|passwd)\s*[:=]\s*\S+/gi,
  /\bBearer\s+\S+/g,
  /\bsk-[A-Za-z0-9]{20,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
];

/**
 * Replace the values that look like a secret.
 *
 * The text of a provider, of a tool or of a log line can be passed here
 * before it is shown to the user.
 */
export function redactSecrets(text: string): string {
  let redacted = text;

  for (const pattern of SECRET_PATTERNS) {
    redacted = redacted.replace(pattern, REDACTED);
  }

  return redacted;
}

/**
 * Replace a known secret and the masked forms of it.
 *
 * A provider usually repeats the key in its error message with some
 * characters hidden (`sk-test-**cret`). The prefix of the key is therefore
 * matched too, up to the end of the word.
 */
export function redactKnownSecret(text: string, secret: string | undefined): string {
  const value = secret?.trim();
  if (!value || value.length < 4) {
    return text;
  }

  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let redacted = text.replace(new RegExp(escaped, 'g'), REDACTED);

  // The masked form keeps the beginning of the key: the whole word that
  // follows the prefix is replaced.
  const separator = Math.max(value.lastIndexOf('-'), value.lastIndexOf('_'));
  if (separator > 0) {
    const prefix = value.slice(0, separator);
    const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    redacted = redacted.replace(new RegExp(`${escapedPrefix}[^\\s"'\\x60,)]*`, 'g'), REDACTED);
  }

  return redacted;
}

/**
 * Redact a text with the patterns and with a known secret.
 *
 * This is the function to call before a message that may contain a key is
 * displayed or written to a log.
 */
export function redact(text: string, secret?: string): string {
  return redactKnownSecret(redactSecrets(text), secret);
}
