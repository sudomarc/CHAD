/**
 * Secret redaction: the values that look like a secret never reach the
 * terminal, a log line or a session history.
 */

import { describe, expect, it } from 'vitest';
import {
  REDACTED,
  isSecretField,
  redact,
  redactKnownSecret,
  redactSecrets,
  redactValue,
} from '../src/security/redaction.js';

describe('redactSecrets', () => {
  it('hides a key that is named', () => {
    const text = 'api_key=sk-abcdefghijklmnopqrstuvwxyz012345';

    expect(redactSecrets(text)).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
    expect(redactSecrets(text)).toContain(REDACTED);
  });

  it('hides a key that is named in a JSON text', () => {
    // The name of the field is between quotes: the text can be JSON, and it
    // must stay readable.
    const text = '{"password":"a very secret word","path":"a.txt"}';

    const redacted = redactSecrets(text);

    expect(redacted).not.toContain('a very secret word');
    expect(redacted).toContain(REDACTED);
    // The other fields are untouched, and the text is still JSON.
    expect(redacted).toContain('"path":"a.txt"');
    expect(() => JSON.parse(redacted)).not.toThrow();
  });

  it('hides a key whose name carries the name of a provider', () => {
    // The name of the variable of a provider is `OPENAI_API_KEY`.
    const text = 'OPENAI_API_KEY=ordinary-long-secret';

    const redacted = redactSecrets(text);

    expect(redacted).not.toContain('ordinary-long-secret');
    expect(redacted).toContain(REDACTED);
  });

  it('hides a key that is named between single quotes', () => {
    const redacted = redactSecrets("{'api_key': 'sk-abcdefghijklmnopqrstuvwxyz012345'}");

    expect(redacted).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
    expect(redacted).toContain(REDACTED);
  });

  it('hides a bearer token', () => {
    expect(redactSecrets('Authorization: Bearer abcdef0123456789')).not.toContain(
      'abcdef0123456789'
    );
  });

  it('hides a token with a well-known prefix', () => {
    const text = 'the key is sk-abcdefghijklmnopqrstuvwxyz012345';

    expect(redactSecrets(text)).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
  });

  it('keeps a text that holds no secret', () => {
    expect(redactSecrets('the answer is 42')).toBe('the answer is 42');
  });

  it('does not take a long time on a text of spaces', () => {
    // The text can come from a file of the workspace. A pattern that
    // repartitions a long run of spaces is quadratic, and the redaction
    // runs on the path of the persistence.
    const text = `password${' '.repeat(64_000)}x`;

    const started = Date.now();
    redactSecrets(text);

    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe('isSecretField', () => {
  it('knows the names of the fields that hold a secret', () => {
    expect(isSecretField('password')).toBe(true);
    expect(isSecretField('API_KEY')).toBe(true);
    expect(isSecretField('api-key')).toBe(true);
    expect(isSecretField('access_token')).toBe(true);
    expect(isSecretField('token')).toBe(true);
    // The name of the variable of a provider.
    expect(isSecretField('OPENAI_API_KEY')).toBe(true);
  });

  it('does not take an ordinary field for a secret', () => {
    expect(isSecretField('path')).toBe(false);
    expect(isSecretField('passwords')).toBe(false);
    expect(isSecretField('command')).toBe(false);
  });
});

describe('redactValue', () => {
  it('masks the value of a field that holds a secret', () => {
    // The value does not look like a secret: the name of the field says
    // that it is one.
    const redacted = redactValue({ password: 'hunter2', path: 'a.txt' }) as Record<string, unknown>;

    expect(redacted.password).toBe(REDACTED);
    expect(redacted.path).toBe('a.txt');
  });

  it('masks the leaves of a structure that holds a secret', () => {
    const redacted = redactValue({ token: { value: 'abc' } }) as Record<string, unknown>;

    expect(JSON.stringify(redacted)).not.toContain('abc');
  });

  it('redacts the strings of the other fields', () => {
    const redacted = redactValue({
      command: 'export KEY=sk-abcdefghijklmnopqrstuvwxyz012345',
    }) as Record<string, unknown>;

    expect(redacted.command).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
  });
});

describe('redactKnownSecret', () => {
  it('hides the key itself', () => {
    const text = 'Incorrect API key provided: sk-test-secret';

    expect(redactKnownSecret(text, 'sk-test-secret')).not.toContain('sk-test-secret');
  });

  it('hides the masked form of the key', () => {
    // The provider repeats the key with some characters hidden.
    const text = 'Incorrect API key provided: sk-test-**cret';

    const redacted = redactKnownSecret(text, 'sk-test-secret');

    expect(redacted).not.toContain('sk-test');
    expect(redacted).toContain(REDACTED);
  });

  it('does nothing when there is no secret', () => {
    expect(redactKnownSecret('a message', undefined)).toBe('a message');
  });
});

describe('redact', () => {
  it('hides the patterns and the known key', () => {
    const text = 'api_key=sk-abcdefghijklmnopqrstuvwxyz012345 and sk-test-secret';

    const redacted = redact(text, 'sk-test-secret');

    expect(redacted).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
    expect(redacted).not.toContain('sk-test-secret');
  });
});
