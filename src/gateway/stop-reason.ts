/**
 * The reasons why a provider stopped.
 *
 * Every provider names the end of its answer in its own way. The runtime
 * knows four reasons: the answer is complete, the answer was cut by the
 * limit of the tokens, the answer asks for a tool, or the answer failed.
 *
 * A stream that ends because the model reached the limit of its tokens
 * is not a finished answer: the reason must travel with the stream, or
 * the runtime reports a truncated answer as a success.
 */

import type { ModelResponse } from './contracts.js';

/** The reason why a response stopped. */
export type StopReason = ModelResponse['stopReason'];

/**
 * The reason of an OpenAI-compatible answer.
 *
 * `stop` is a finished answer, `length` is an answer that was cut, and
 * `tool_calls` is an answer that asks for a tool. Everything else — a
 * filter, a refusal — is a failure.
 */
export function openAiStopReason(finishReason: string): StopReason {
  switch (finishReason) {
    case 'stop':
      return 'end_turn';
    case 'length':
      return 'max_tokens';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    default:
      return 'error';
  }
}

/**
 * The reason of an Anthropic answer.
 *
 * `stop_sequence` is a finished answer: the model stopped where it was
 * told to stop. A refusal is a failure.
 */
export function anthropicStopReason(stopReason: string): StopReason {
  switch (stopReason) {
    case 'end_turn':
    case 'stop_sequence':
    case 'pause_turn':
      return 'end_turn';
    case 'max_tokens':
      return 'max_tokens';
    case 'tool_use':
      return 'tool_use';
    default:
      return 'error';
  }
}

/**
 * The reason of a Gemini answer.
 *
 * `STOP` is a finished answer, `MAX_TOKENS` is an answer that was cut,
 * and everything else — a safety block, a recitation — is a failure.
 */
export function googleStopReason(finishReason: string): StopReason {
  switch (finishReason.toUpperCase()) {
    case 'STOP':
      return 'end_turn';
    case 'MAX_TOKENS':
      return 'max_tokens';
    default:
      return 'error';
  }
}
