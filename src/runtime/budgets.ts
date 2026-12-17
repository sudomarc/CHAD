/**
 * The budgets of a run: what they are, and in which order they are
 * checked.
 *
 * A budget is a maximum, and not a check between two iterations: the
 * wall clock is a deadline, the number of the calls of tool is counted
 * before a call is refused, and the output that is kept never exceeds
 * the limit — the text that marks the truncation included.
 */

/** The text that marks a truncated output. */
export const TRUNCATION_MARKER = '\n...[output truncated]';

/**
 * The wall clock of the run is exhausted.
 *
 * The error tells the two stops of a run apart: the user cancelled it,
 * or the deadline of the run was reached. The report says which one it
 * was.
 */
export class DeadlineExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeadlineExceededError';
  }
}

/** The budgets of a run, in the order in which they are checked. */
export const BUDGET_ORDER = ['wall-clock', 'iterations', 'requests', 'tool-calls'] as const;

/** The name of a budget. */
export type BudgetName = (typeof BUDGET_ORDER)[number];

/** What the run has used of its budgets. */
export interface BudgetUsage {
  /** The seconds the run has been going on. */
  readonly wallClockSeconds: number;
  readonly iterations: number;
  readonly requests: number;
  readonly toolCalls: number;
}

/** A budget that is exhausted. */
export interface ExhaustedBudget {
  readonly name: BudgetName;
  readonly message: string;
}

/**
 * The first budget that is exhausted.
 *
 * The order is the one of `BUDGET_ORDER`: the wall clock comes first,
 * because it bounds everything else; then the iterations, then the
 * requests, then the calls of tool. A run that reaches several budgets
 * at once reports the one that comes first in this order, and the order
 * never changes between two runs.
 */
export function firstExhaustedBudget(
  usage: BudgetUsage,
  limits: {
    readonly maxIterations: number;
    readonly maxRequests: number;
    readonly maxToolCalls: number;
    readonly maxWallClockSeconds: number;
  }
): ExhaustedBudget | null {
  if (usage.wallClockSeconds >= limits.maxWallClockSeconds) {
    return {
      name: 'wall-clock',
      message: `Wall-clock limit (${limits.maxWallClockSeconds}s) exhausted`,
    };
  }

  if (usage.iterations >= limits.maxIterations) {
    return {
      name: 'iterations',
      message: `Iteration limit (${limits.maxIterations}) exhausted`,
    };
  }

  if (usage.requests >= limits.maxRequests) {
    return {
      name: 'requests',
      message: `Model request limit (${limits.maxRequests}) exhausted`,
    };
  }

  if (usage.toolCalls >= limits.maxToolCalls) {
    return {
      name: 'tool-calls',
      message: `Tool call limit (${limits.maxToolCalls}) exhausted`,
    };
  }

  return null;
}

/**
 * Cut a text at a limit of bytes, without splitting a character.
 *
 * The limit counts the bytes of the UTF-8 encoding, and not the
 * characters: a character of four bytes is worth four bytes. A cut in
 * the middle of a character would leave a piece of it in the output.
 */
export function cutAtBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';

  let bytes = 0;
  let end = 0;

  // The loop walks the text by character: a character that needs two
  // units is kept whole.
  for (const character of text) {
    const size = Buffer.byteLength(character, 'utf8');
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += character.length;
  }

  return text.slice(0, end);
}

/**
 * Bound an output to a limit of bytes.
 *
 * The output that is kept never exceeds the limit: the text that marks
 * the truncation is part of it, and not added to it. When the limit is
 * too small for the marker, the output is cut without it — the limit is
 * the limit.
 */
export function boundOutput(output: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';

  if (Buffer.byteLength(output, 'utf8') <= maxBytes) {
    return output;
  }

  const markerBytes = Buffer.byteLength(TRUNCATION_MARKER, 'utf8');
  if (markerBytes >= maxBytes) {
    // The marker does not fit: the output is cut, and the report of the
    // run says that it was cut.
    return cutAtBytes(output, maxBytes);
  }

  return `${cutAtBytes(output, maxBytes - markerBytes)}${TRUNCATION_MARKER}`;
}
