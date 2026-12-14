/**
 * Normalization of the failures of the providers.
 *
 * Every provider writes its own errors: the status code, the body and the
 * text of the message differ from one provider to the next. The gateway
 * turns them into a `ProviderError` that carries a kind — authentication,
 * rate limit, timeout, and so on — so that the runtime and the interface
 * can decide what to do without reading the text of a message.
 *
 * The detail of the answer is redacted by the adapter before it reaches
 * this module: a provider can repeat the key in the body of its error.
 */

import { ProviderError } from '../domain/contracts.js';
import type { ProviderErrorKind, ProviderName } from '../domain/contracts.js';

/**
 * The kind of failure a status code describes.
 *
 * The mapping follows the usual meaning of the codes of the APIs: 401 is
 * a refused key, 403 a refused right, 404 a model that does not exist, 429
 * a rate limit, and a status of 500 or more a failure of the provider.
 */
export function providerErrorKindFor(status: number): ProviderErrorKind {
  if (status === 401) return 'authentication';
  if (status === 403) return 'permission';
  if (status === 404) return 'unavailable_model';
  if (status === 408) return 'timeout';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'server';
  if (status >= 400) return 'invalid_request';
  return 'unknown';
}

/**
 * The error of a request that the provider refused.
 *
 * The detail is the body of the answer, already redacted by the adapter.
 * It is kept in the message because it is the only place where the
 * provider explains what it refused.
 */
export function providerErrorFromStatus(
  provider: ProviderName,
  status: number,
  detail: string,
  cause?: Error
): ProviderError {
  const text = detail.trim();
  const message = text
    ? `${provider} request failed (${status}): ${text}`
    : `${provider} request failed (${status})`;

  return new ProviderError(message, provider, status, cause, providerErrorKindFor(status));
}

/** The error of a request that took too long. */
export function providerTimeoutError(provider: ProviderName, cause?: Error): ProviderError {
  return new ProviderError(`${provider} request timed out`, provider, undefined, cause, 'timeout');
}

/**
 * The error of a request that never reached the provider.
 *
 * The network is between the application and the provider: the failure
 * can be temporary, and it is not the refusal of the provider.
 */
export function providerNetworkError(provider: ProviderName, cause?: Error): ProviderError {
  return new ProviderError(
    `${provider} request failed: the provider was not reached`,
    provider,
    undefined,
    cause,
    'network'
  );
}

/**
 * Turn any failure of a provider into a `ProviderError`.
 *
 * An error that is already normalized is kept as it is. A request that was
 * aborted is a timeout, and any other failure is a failure of the
 * network.
 */
export function providerErrorFrom(provider: ProviderName, error: unknown): ProviderError {
  if (error instanceof ProviderError) {
    return error;
  }

  const cause = error instanceof Error ? error : undefined;
  if (cause?.name === 'AbortError') {
    return providerTimeoutError(provider, cause);
  }

  return providerNetworkError(provider, cause);
}

/**
 * Whether a failure can be tried again.
 *
 * A rate limit, a failure of the provider, a timeout and a failure of the
 * network are temporary. A refused key or a refused request are not: the
 * same request would fail the same way.
 */
export function isRetryableProviderError(error: unknown): boolean {
  if (!(error instanceof ProviderError)) {
    return false;
  }

  return (
    error.kind === 'rate_limit' ||
    error.kind === 'server' ||
    error.kind === 'network' ||
    error.kind === 'timeout'
  );
}
