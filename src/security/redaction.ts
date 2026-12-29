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
 * The names of the fields that hold a secret.
 *
 * A name can carry a prefix: the name of the variable of a provider is
 * `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or `NVIDIA_API_KEY`, and the name
 * of the field of a tool call can be the same.
 */
const SECRET_NAME =
  '(?:[A-Za-z0-9]+[_-])*(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd)';

/**
 * The patterns of the values that look like a secret.
 *
 * They are the same as the ones of the Python implementation: a key that is
 * named, a bearer token, and the well-known prefixes of the tokens.
 */
const TOKEN_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+\S+/g,
  /\bsk-[A-Za-z0-9]{20,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
];

/**
 * The names of the fields that hold a secret, in a structure.
 *
 * The list is wider than the one of the text: in a structure, the name of
 * the field says what the value is. A field called `token` holds a token.
 */
const SECRET_FIELD_NAME =
  /^(?:(?:[A-Za-z0-9]+[_-])*(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|token|password|passwd|secret))$/i;

/**
 * Whether a name of a field holds a secret.
 *
 * The name is compared without the case and without the punctuation: a
 * field called `API_KEY` or `api-key` holds a secret too.
 */
export function isSecretField(name: string): boolean {
  return SECRET_FIELD_NAME.test(name);
}

/**
 * Replace the values that look like a secret.
 *
 * The text of a provider, of a tool or of a log line can be passed here
 * before it is shown to the user.
 */
export function redactSecrets(text: string): string {
  let redacted = text;

  // The four cases of a named value are matched one by one.
  //
  // They are not merged into a single pattern on purpose: a pattern that
  // accepts an optional quote between two repetitions of whitespace is
  // quadratic when the text holds a long run of spaces without a separator.
  // The text can come from a file of the workspace, and the redaction runs
  // on the path of the persistence.

  // The name and the value are between quotes: `"password": "value"`. The
  // quotes are kept: the text can be JSON, and it must stay readable.
  redacted = redacted.replace(
    new RegExp(`\\b(${SECRET_NAME})\\b(\\s*)(["'])(\\s*[:=]\\s*)(["'])([^"']*)\\5`, 'gi'),
    (
      _match,
      name: string,
      space: string,
      keyQuote: string,
      separator: string,
      valueQuote: string
    ) => `${name}${space}${keyQuote}${separator}${valueQuote}${REDACTED}${valueQuote}`
  );

  // The name is between quotes and the value is not: `"password": value`.
  redacted = redacted.replace(
    new RegExp(`\\b(${SECRET_NAME})\\b(\\s*)(["'])(\\s*[:=]\\s*)([^\\s"',;]+)`, 'gi'),
    (_match, name: string, space: string, keyQuote: string, separator: string) =>
      `${name}${space}${keyQuote}${separator}${REDACTED}`
  );

  // The name is not between quotes and the value is: `password: "value"`.
  redacted = redacted.replace(
    new RegExp(`\\b(${SECRET_NAME})\\b(\\s*[:=]\\s*)(["'])([^"']*)\\3`, 'gi'),
    (_match, name: string, separator: string, valueQuote: string) =>
      `${name}${separator}${valueQuote}${REDACTED}${valueQuote}`
  );

  // Neither the name nor the value is between quotes: `password=value`.
  redacted = redacted.replace(
    new RegExp(`\\b(${SECRET_NAME})\\b(\\s*[:=]\\s*)([^\\s"',;]+)`, 'gi'),
    (_match, name: string, separator: string) => `${name}${separator}${REDACTED}`
  );

  for (const pattern of TOKEN_PATTERNS) {
    redacted = redacted.replace(pattern, REDACTED);
  }

  return redacted;
}

/**
 * Redact the values of a tree.
 *
 * The tree is the payload of an event, the arguments of a call of tool, or
 * any other structure of values. Every string it holds is redacted, and the
 * value of a field whose name holds a secret is masked whatever it is: a
 * password that looks like a word is still a password.
 */
export function redactValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactSecrets(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item));
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        isSecretField(key) ? maskSecretValue(item) : redactValue(item),
      ])
    );
  }

  return value;
}

/**
 * Mask a value that is under a field whose name holds a secret.
 *
 * The value is masked whatever it is: a string, a number, a list. A nested
 * structure keeps its shape, but every leaf it holds is masked.
 */
function maskSecretValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => maskSecretValue(item));
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, maskSecretValue(item)])
    );
  }

  return REDACTED;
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
