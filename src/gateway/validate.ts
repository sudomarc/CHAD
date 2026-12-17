/**
 * The validation of the answers of the providers.
 *
 * The answer of a provider crosses a boundary: it is the JSON of a
 * vendor, and it becomes the contract of the domain. The contract has a
 * schema, and the answer is parsed with it: a malformed answer is
 * refused where it enters, with the kind of failure that says it is the
 * answer that is wrong — and not the network, and not the model.
 */

import type { z } from 'zod';
import { ProviderError } from '../domain/contracts.js';
import type { ProviderName } from '../domain/contracts.js';
import { ModelResponseSchema, describeIssues } from '../domain/schemas.js';
import type { ModelResponse } from '../domain/schemas.js';
import { StreamChunkSchema } from './contracts.js';
import type { StreamChunk } from './contracts.js';

/** The reasons why a value does not match a schema, in one line. */
export { describeIssues };

/**
 * The error of an answer that does not match its schema.
 *
 * The failure is not retried: the same answer would be read the same
 * way.
 */
export function invalidResponse(
  provider: ProviderName,
  detail: string,
  cause?: Error
): ProviderError {
  return new ProviderError(
    `${provider} answer is invalid: ${detail}`,
    provider,
    undefined,
    cause,
    'invalid_response'
  );
}

/**
 * Parse the answer of a provider.
 *
 * The answer that does not match the contract of the domain is refused
 * with a `ProviderError` of the kind `invalid_response`.
 */
export function parseModelResponse(provider: ProviderName, value: unknown): ModelResponse {
  const parsed = ModelResponseSchema.safeParse(value);
  if (!parsed.success) {
    throw invalidResponse(provider, describeIssues(parsed.error));
  }
  return parsed.data;
}

/**
 * Parse the body of a provider with the schema of its own shape.
 *
 * The shape belongs to the provider, and not to the domain: it is checked
 * here, before the body becomes the contract of the domain. A body of the
 * wrong shape is refused with the kind of failure that says the answer is
 * wrong — and not the network, and not the model.
 */
export function parseProviderBody<T>(
  provider: ProviderName,
  schema: z.ZodType<T>,
  value: unknown
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw invalidResponse(provider, describeIssues(parsed.error));
  }
  return parsed.data;
}

/**
 * Parse a chunk of a stream.
 *
 * A chunk that does not match the contract is refused: the stream of a
 * provider that sends something else is not a stream of CHAD.
 */
export function parseStreamChunk(provider: ProviderName, value: unknown): StreamChunk {
  const parsed = StreamChunkSchema.safeParse(value);
  if (!parsed.success) {
    throw invalidResponse(provider, describeIssues(parsed.error));
  }
  return parsed.data;
}
