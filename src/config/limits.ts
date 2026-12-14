/**
 * Resolution of the limits of the agent loop.
 *
 * A limit comes from three places, in this order: the command line, the
 * configuration file, then the built-in default. The resolution is a pure
 * function, so the precedence can be tested without running a command.
 */

import type { LoopLimits } from '../domain/contracts.js';
import { DEFAULT_LOOP_LIMITS } from '../domain/contracts.js';

/** The limits of the agent loop, as they are read from a configuration. */
export interface ConfiguredLimits {
  readonly maxIterations: number;
  readonly maxRequests: number;
  readonly maxToolCalls: number;
  readonly maxWallClockSeconds: number;
  readonly maxOutputBytes: number;
}

/** The limits that can be given on the command line, as raw strings. */
export interface LimitOverrides {
  readonly maxIterations?: string;
  readonly maxRequests?: string;
  readonly maxToolCalls?: string;
}

/**
 * Parse a limit given on the command line.
 *
 * `undefined` means the option was not given, so the value of the
 * configuration file is used. A value that is not a positive number is
 * reported: it is almost always a typo, and silently ignoring it would run
 * the task with a different limit than the one the user asked for.
 */
export function parseLimit(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid limit '${value}': expected a positive integer`);
  }
  return parsed;
}

/**
 * Resolve the limits of the agent loop.
 *
 * Every limit of the configuration file is applied: a limit that the user has
 * saved must apply to every entry point, not only to the ones that happen to
 * read it.
 */
export function resolveLimits(overrides: LimitOverrides, configured: ConfiguredLimits): LoopLimits {
  return {
    maxIterations: parseLimit(overrides.maxIterations) ?? configured.maxIterations,
    maxRequests: parseLimit(overrides.maxRequests) ?? configured.maxRequests,
    maxToolCalls: parseLimit(overrides.maxToolCalls) ?? configured.maxToolCalls,
    maxWallClockSeconds: configured.maxWallClockSeconds,
    maxOutputBytes: configured.maxOutputBytes,
  };
}

/** The limits used when nothing is configured. */
export function defaultLimits(): LoopLimits {
  return { ...DEFAULT_LOOP_LIMITS };
}
