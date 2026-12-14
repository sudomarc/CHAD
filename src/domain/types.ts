/**
 * Additional domain types and utilities.
 */

// ============================================================================
// Option Type (Maybe)
// ============================================================================

export type Option<T> = T | null | undefined;

export function some<T>(value: T): NonNullable<T> {
  return value as NonNullable<T>;
}

export function none<T>(): Option<T> {
  return null;
}

export function isSome<T>(value: Option<T>): value is NonNullable<T> {
  return value !== null && value !== undefined;
}

export function isNone<T>(value: Option<T>): value is null | undefined {
  return value === null || value === undefined;
}

export function map<T, U>(option: Option<T>, fn: (value: T) => U): Option<U> {
  return isSome(option) ? fn(option) : null;
}

export function flatMap<T, U>(option: Option<T>, fn: (value: T) => Option<U>): Option<U> {
  return isSome(option) ? fn(option) : null;
}

export function getOrElse<T>(option: Option<T>, defaultValue: T): T {
  return isSome(option) ? option : defaultValue;
}

// ============================================================================
// Async Utilities
// ============================================================================

export interface CancellationToken {
  readonly aborted: boolean;
  readonly signal: AbortSignal;
  throwIfAborted(): void;
}

export function createCancellationToken(): CancellationToken {
  const controller = new AbortController();
  return {
    get aborted() { return controller.signal.aborted; },
    get signal() { return controller.signal; },
    throwIfAborted() {
      if (controller.signal.aborted) {
        throw new DOMException('Cancelled', 'AbortError');
      }
    },
  };
}

export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  timeoutError: Error = new Error(`Timeout after ${ms}ms`)
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(timeoutError), ms)
    ),
  ]);
}

export async function retry<T>(
  fn: () => Promise<T>,
  options: {
    readonly maxAttempts: number;
    readonly baseDelayMs: number;
    readonly maxDelayMs: number;
    readonly shouldRetry?: (error: Error) => boolean;
  }
): Promise<T> {
  let lastError: Error | undefined;
  for (let attempt = 1; attempt <= options.maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (attempt === options.maxAttempts) break;
      if (options.shouldRetry && !options.shouldRetry(lastError)) break;
      const delay = Math.min(
        options.baseDelayMs * 2 ** (attempt - 1),
        options.maxDelayMs
      );
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  throw lastError ?? new Error('Retry attempts exhausted without an error.');
}

// ============================================================================
// Stream Utilities (Web Streams API)
// ============================================================================

export function createTransformStream<T, U>(
  transform: (chunk: T, controller: TransformStreamDefaultController<U>) => void | Promise<void>
): TransformStream<T, U> {
  return new TransformStream({
    transform,
  });
}

export function createReadableStream<T>(
  start: (controller: ReadableStreamDefaultController<T>) => void | Promise<void>
): ReadableStream<T> {
  return new ReadableStream({ start });
}

export async function streamToArray<T>(stream: ReadableStream<T>): Promise<T[]> {
  const reader = stream.getReader();
  const result: T[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      result.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return result;
}

// ============================================================================
// JSON Utilities
// ============================================================================

export function safeJsonParse<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export function safeJsonStringify(value: unknown, fallback = ''): string {
  try {
    return JSON.stringify(value);
  } catch {
    return fallback;
  }
}

// ============================================================================
// Path Utilities
// ============================================================================

export function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:\\/.test(path);
}

export function normalizePath(path: string): string {
  return path.replace(/\/+/g, '/').replace(/\\/g, '/');
}

export function joinPaths(...parts: string[]): string {
  return normalizePath(parts.filter(Boolean).join('/'));
}

export function relativePath(from: string, to: string): string {
  const fromParts = normalizePath(from).split('/').filter(Boolean);
  const toParts = normalizePath(to).split('/').filter(Boolean);
  let i = 0;
  while (i < fromParts.length && i < toParts.length && fromParts[i] === toParts[i]) {
    i++;
  }
  const up = fromParts.length - i;
  const result = [...Array(up).fill('..'), ...toParts.slice(i)];
  return result.join('/') || '.';
}

// ============================================================================
// Deep Readonly
// ============================================================================

export type DeepReadonly<T> = {
  readonly [P in keyof T]: DeepReadonly<T[P]>;
};

export type DeepMutable<T> = {
  -readonly [P in keyof T]: DeepMutable<T[P]>;
};

// ============================================================================
// Environment
// ============================================================================

export function getEnv(key: string): string | undefined {
  return process.env[key];
}

export function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Required environment variable ${key} is not set`);
  }
  return value;
}

export function getEnvBool(key: string, defaultValue = false): boolean {
  const value = process.env[key];
  if (value === undefined) return defaultValue;
  return value === '1' || value.toLowerCase() === 'true';
}

export function getEnvInt(key: string, defaultValue: number): number {
  const value = process.env[key];
  if (value === undefined) return defaultValue;
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? defaultValue : parsed;
}