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

import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';

/** Name of the file that holds the keys, inside the `chad` directory. */
export const CREDENTIALS_FILENAME = 'credentials.json';

/** The providers that need no credential. */
const KEYLESS_PROVIDERS = new Set(['fake']);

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
  } catch (error) {
    throw new Error(
      `The credential file ${path} is not valid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`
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
 * read it.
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

  const credentials = await readCredentials(path);
  credentials[name] = key;

  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700).catch(() => undefined);

  const tempPath = `${path}.tmp.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  await writeFile(tempPath, `${JSON.stringify(credentials, null, 2)}\n`, {
    mode: 0o600,
    encoding: 'utf-8',
  });
  await chmod(tempPath, 0o600);
  await rename(tempPath, path);

  return path;
}

/** Remove the saved key of a provider. */
export async function deleteCredential(
  provider: string,
  path: string = credentialsPath()
): Promise<boolean> {
  const name = provider.trim().toLowerCase();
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
 * A damaged credential file is not an error here: the provider is simply
 * reported as unusable, and the message of the caller explains why.
 */
export async function hasApiKey(
  provider: string,
  options: CredentialOptions = {}
): Promise<boolean> {
  if (!providerNeedsApiKey(provider)) {
    return true;
  }

  try {
    return (await resolveApiKey(provider, options)) !== undefined;
  } catch {
    return false;
  }
}

/**
 * Whether a credential is available for each of the given providers.
 *
 * The credential file is read once: the list of the providers is shown when
 * the user opens the selector, and a file read per provider would be
 * needlessly slow.
 */
export async function providerCredentialStatus(
  providers: readonly string[],
  options: CredentialOptions = {}
): Promise<Record<string, boolean>> {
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

  const status: Record<string, boolean> = {};
  for (const provider of providers) {
    const name = provider.toLowerCase();
    status[name] =
      !providerNeedsApiKey(name) ||
      environmentApiKey(name, env) !== undefined ||
      saved[name] !== undefined;
  }
  return status;
}

/** Whether an error means "the file does not exist". */
function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT'
  );
}
