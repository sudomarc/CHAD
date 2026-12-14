/**
 * Credential store: the API keys of the providers.
 *
 * The keys live outside the repository, in the configuration directory of the
 * user (`~/.config/chad/credentials.json` by default). The file is written
 * with the mode 0600 and its directory with the mode 0700: a secret must
 * never end up in a repository, in `chad.toml`, in a session history or in a
 * log line.
 *
 * The environment variable of the provider has the priority:
 * `OPENAI_API_KEY` wins over the key saved for `openai`, so a user can
 * override the saved key for one run.
 */

import { chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';

/** Name of the file that holds the keys, inside the `chad` directory. */
export const CREDENTIALS_FILENAME = 'credentials.json';

/** The providers that need no credential. */
const KEYLESS_PROVIDERS = new Set(['fake']);

/** How long a save waits for the lock of another instance. */
const LOCK_TIMEOUT_MS = 5000;

/** How long a save waits between two attempts to take the lock. */
const LOCK_RETRY_MS = 50;

export interface CredentialOptions {
  /** Path of the credential file; the default is the user configuration. */
  readonly path?: string;
  /** Environment used to look for the variables of the providers. */
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * The path of the credential file.
 *
 * `XDG_CONFIG_HOME` is honoured when it is set, otherwise the
 * `~/.config` directory is used.
 */
export function credentialsPath(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg && xdg.length > 0 ? resolve(xdg) : resolve(env.HOME ?? homedir(), '.config');
  return resolve(base, 'chad', CREDENTIALS_FILENAME);
}

/** The environment variable of a provider, for example `OPENAI_API_KEY`. */
export function environmentVariableName(provider: string): string {
  return `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
}

/** The key of a provider found in the environment. */
export function environmentApiKey(
  provider: string,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  const value = env[environmentVariableName(provider)]?.trim();
  return value && value.length > 0 ? value : undefined;
}

/** Whether a provider works without a credential. */
export function providerNeedsApiKey(provider: string): boolean {
  return !KEYLESS_PROVIDERS.has(provider.toLowerCase());
}

/**
 * Read the saved keys.
 *
 * A missing file is not an error: it simply means that no key was saved yet.
 * A damaged file is reported, so the user can repair it instead of losing
 * the keys silently.
 */
export async function readCredentials(
  path: string = credentialsPath()
): Promise<Record<string, string>> {
  let content: string;

  try {
    content = await readFile(path, 'utf-8');
  } catch (error) {
    if (isMissingFileError(error)) {
      return {};
    }
    throw error;
  }

  if (content.trim() === '') {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    // The message of the parser is not reported: it can contain the value
    // that failed to parse, and that value can be a secret.
    throw new Error(
      `The credential file ${path} is not valid JSON. Repair or delete the file, then try again.`
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`The credential file ${path} must contain an object of provider keys.`);
  }

  const credentials: Record<string, string> = {};
  for (const [provider, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === 'string' && value.length > 0) {
      credentials[provider.toLowerCase()] = value;
    }
  }
  return credentials;
}

/**
 * Save the key of a provider.
 *
 * The file is replaced atomically and its mode is 0600: only the user can
 * read it. The read and the replacement are protected by a lock file, so two
 * instances that save a key at the same time cannot lose one of them.
 */
export async function writeCredential(
  provider: string,
  apiKey: string,
  path: string = credentialsPath()
): Promise<string> {
  const name = provider.trim().toLowerCase();
  const key = apiKey.trim();

  if (!name) {
    throw new Error('A provider name is required.');
  }
  if (!key) {
    throw new Error('The API key must not be empty.');
  }

  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await secureDirectory(directory);

  return withLock(path, async () => {
    const credentials = await readCredentials(path);
    credentials[name] = key;

    const tempPath = `${path}.tmp.${Date.now()}.${Math.random().toString(36).slice(2)}`;
    await writeFile(tempPath, `${JSON.stringify(credentials, null, 2)}\n`, {
      mode: 0o600,
      encoding: 'utf-8',
    });
    await chmod(tempPath, 0o600);
    await rename(tempPath, path);

    return path;
  });
}

/**
 * Give a directory the mode 0700.
 *
 * A directory that cannot be secured is an error: another user with write
 * access to it could remove or replace the keys.
 */
async function secureDirectory(directory: string): Promise<void> {
  try {
    await chmod(directory, 0o700);
  } catch (error) {
    throw new Error(
      `The credential directory ${directory} could not be secured (mode 0700): ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

/**
 * Run an operation with the lock of the credential file.
 *
 * The lock is a file created exclusively. When it is already there, the
 * operation waits for it: the read and the replacement of the file are then
 * not interleaved with another process.
 */
async function withLock<T>(path: string, operation: () => Promise<T>): Promise<T> {
  const lockPath = `${path}.lock`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;

  while (true) {
    try {
      const handle = await open(lockPath, 'wx', 0o600);
      await handle.close();
      break;
    } catch (error) {
      if (!isLockError(error)) {
        throw error;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `The credential file ${path} is locked by another CHAD instance. ` +
            `Try again, or remove the lock file ${lockPath} when no instance is running.`
        );
      }
      await sleep(LOCK_RETRY_MS);
    }
  }

  try {
    return await operation();
  } finally {
    await rm(lockPath, { force: true });
  }
}

/** Remove the saved key of a provider. */
export async function deleteCredential(
  provider: string,
  path: string = credentialsPath()
): Promise<boolean> {
  const name = provider.trim().toLowerCase();

  // Nothing to remove when the file does not exist: the directory of the
  // credentials is not created for a removal.
  try {
    await stat(path);
  } catch (error) {
    if (isMissingFileError(error)) {
      return false;
    }
    throw error;
  }

  return withLock(path, async () => {
    const credentials = await readCredentials(path);
    if (!(name in credentials)) {
      return false;
    }

    delete credentials[name];

    const tempPath = `${path}.tmp.${Date.now()}.${Math.random().toString(36).slice(2)}`;
    await writeFile(tempPath, `${JSON.stringify(credentials, null, 2)}\n`, {
      mode: 0o600,
      encoding: 'utf-8',
    });
    await chmod(tempPath, 0o600);
    await rename(tempPath, path);
    return true;
  });
}

/**
 * The key of a provider: the environment first, then the saved key.
 *
 * The key is never returned in a message or written to a log.
 */
export async function resolveApiKey(
  provider: string,
  options: CredentialOptions = {}
): Promise<string | undefined> {
  const env = options.env ?? process.env;
  const fromEnvironment = environmentApiKey(provider, env);
  if (fromEnvironment) {
    return fromEnvironment;
  }

  const path = options.path ?? credentialsPath(env);
  const credentials = await readCredentials(path);
  return credentials[provider.trim().toLowerCase()];
}

/**
 * Whether a provider can be used: it needs no key, or a key is available.
 *
 * A damaged or unreadable credential file is reported: the caller can tell
 * the user to repair the file instead of asking for a key that cannot be
 * saved.
 */
export async function hasApiKey(
  provider: string,
  options: CredentialOptions = {}
): Promise<boolean> {
  if (!providerNeedsApiKey(provider)) {
    return true;
  }

  return (await resolveApiKey(provider, options)) !== undefined;
}

/**
 * Whether a credential is available for each of the given providers.
 *
 * The credential file is read once: the list of the providers is shown when
 * the user opens the selector, and a file read per provider would be
 * needlessly slow.
 */
/**
 * Where the credential of a provider comes from.
 *
 * The source matters to the user: a key of the environment is available only
 * while the environment holds it, a stored key survives the session.
 */
export type CredentialSource =
  /** The provider needs no key. */
  | 'not-required'
  /** The key comes from the environment of the process. */
  | 'environment'
  /** The key is stored in the file of the user. */
  | 'stored'
  /** No key is available. */
  | 'none';

export async function providerCredentialStatus(
  providers: readonly string[],
  options: CredentialOptions = {}
): Promise<Record<string, CredentialSource>> {
  const env = options.env ?? process.env;
  const path = options.path ?? credentialsPath(env);

  let saved: Record<string, string> = {};
  try {
    saved = await readCredentials(path);
  } catch {
    // A damaged file is reported when the key is written; the list only
    // says that no key is available.
    saved = {};
  }

  const status: Record<string, CredentialSource> = {};
  for (const provider of providers) {
    const name = provider.toLowerCase();
    if (!providerNeedsApiKey(name)) {
      status[name] = 'not-required';
    } else if (environmentApiKey(name, env) !== undefined) {
      status[name] = 'environment';
    } else if (saved[name] !== undefined) {
      status[name] = 'stored';
    } else {
      status[name] = 'none';
    }
  }
  return status;
}

/** Whether an error means "the file does not exist". */
function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT'
  );
}

/** Whether an error means "the lock is already taken". */
function isLockError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: string }).code === 'EEXIST'
  );
}

/** Wait for a short time, between two attempts to take the lock. */
function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}
