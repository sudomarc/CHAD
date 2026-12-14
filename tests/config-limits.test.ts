/**
 * Resolution of the limits of the agent loop.
 *
 * A limit comes from the command line, then from the configuration file, then
 * from the built-in default. Every limit of the configuration file must be
 * applied: a limit that the user has saved cannot apply to `chad run` only.
 */

import { describe, expect, it } from 'vitest';
import { defaultLimits, parseLimit, resolveLimits } from '../src/config/limits.js';
import { DEFAULT_LOOP_LIMITS } from '../src/domain/contracts.js';

const CONFIGURED = {
  maxIterations: 7,
  maxRequests: 3,
  maxToolCalls: 11,
  maxWallClockSeconds: 42,
  maxOutputBytes: 1234,
};

describe('parseLimit', () => {
  it('returns undefined when the option was not given', () => {
    expect(parseLimit(undefined)).toBeUndefined();
  });

  it('reads a positive integer', () => {
    expect(parseLimit('15')).toBe(15);
  });

  it('refuses a value that is not a positive integer', () => {
    expect(() => parseLimit('0')).toThrow(/Invalid limit/);
    expect(() => parseLimit('-3')).toThrow(/Invalid limit/);
    expect(() => parseLimit('abc')).toThrow(/Invalid limit/);
  });
});

describe('resolveLimits', () => {
  it('applies every limit of the configuration file', () => {
    expect(resolveLimits({}, CONFIGURED)).toEqual(CONFIGURED);
  });

  it('gives the command line priority over the configuration file', () => {
    const limits = resolveLimits({ maxIterations: '2', maxRequests: '5' }, CONFIGURED);

    expect(limits.maxIterations).toBe(2);
    expect(limits.maxRequests).toBe(5);
    expect(limits.maxToolCalls).toBe(CONFIGURED.maxToolCalls);
  });

  it('applies the wall clock and the output limits of the configuration file', () => {
    // These two limits have no command line option: they can only come from
    // the configuration file, and they must not fall back to the default.
    const limits = resolveLimits({}, CONFIGURED);

    expect(limits.maxWallClockSeconds).toBe(42);
    expect(limits.maxOutputBytes).toBe(1234);
  });

  it('refuses an invalid command line limit instead of ignoring it', () => {
    expect(() => resolveLimits({ maxRequests: 'zero' }, CONFIGURED)).toThrow(/Invalid limit/);
  });
});

describe('defaultLimits', () => {
  it('returns the built-in limits', () => {
    expect(defaultLimits()).toEqual(DEFAULT_LOOP_LIMITS);
  });

  it('returns a new object: the caller cannot change the shared default', () => {
    const limits = defaultLimits();

    expect(limits).not.toBe(DEFAULT_LOOP_LIMITS);
  });
});
