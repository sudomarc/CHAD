/**
 * Secret redaction: the values that look like a secret never reach the
 * terminal, a log line or a session history.
 */

import { describe, expect, it } from 'vitest';
import { REDACTED, redact, redactKnownSecret, redactSecrets } from '../src/security/redaction.js';

describe('redactSecrets', () => {
  it('hides a key that is named', () => {
    const text = 'api_key=sk-abcdefghijklmnopqrstuvwxyz012345';

    expect(redactSecrets(text)).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
    expect(redactSecrets(text)).toContain(REDACTED);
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
