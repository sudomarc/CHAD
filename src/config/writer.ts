/**
 * Atomic configuration writer with preservation of existing settings.
 */

import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parse as parseToml, stringify } from '@iarna/toml';
import type { Config } from '../domain/contracts.js';
import { ConfigSchema } from './schema.js';
import { removeTomlTableKey, setTomlTableKeys, updateTomlTable } from './toml.js';

const _CONFIG_FILENAME = 'chad.toml';

/**
 * Render a key/value pair in TOML.
 *
 * The TOML library does the quoting, so a value with a special character is
 * written correctly.
 */
function renderTomlValue(key: string, value: string | number | boolean): string {
  const rendered = stringify({ [key]: value })
    .split('\n')
    .filter((line) => line.trim() !== '')
    .join('\n');
  return rendered;
}

/**
 * Whether an error means "the file does not exist".
 *
 * Only this case may be treated as "no configuration yet": every other
 * failure (unreadable file, invalid TOML) must stop the write so existing
 * settings are never silently dropped.
 */
function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT'
  );
}

// ============================================================================
// Atomic Write
// ============================================================================

export interface SaveProviderModelOptions {
  readonly configPath: string;
  readonly provider: string;
  readonly model: string;
  readonly workspaceRoot?: string;
}

export async function saveProviderModel(options: SaveProviderModelOptions): Promise<string> {
  const configPath = resolve(options.configPath);
  const provider = options.provider.trim();
  const model = options.model.trim();

  // Validate inputs
  if (!provider || !model) {
    throw new Error('Provider and model must be non-empty strings');
  }
  if (
    provider.includes('\n') ||
    provider.includes('\r') ||
    model.includes('\n') ||
    model.includes('\r')
  ) {
    throw new Error('Provider and model must be single-line strings');
  }

  // Read existing config
  let existingContent = '';
  let existingMode = 0o600;
  let existingData: Record<string, unknown> = {};

  let exists = true;
  try {
    const stats = await stat(configPath);
    existingMode = stats.mode & 0o777;
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error;
    }
    exists = false;
  }

  if (exists) {
    // An existing file must be readable and valid: an unreadable or malformed
    // configuration is reported instead of being replaced.
    existingContent = await readFile(configPath, 'utf-8');
    existingData = parseToml(existingContent) as Record<string, unknown>;
  }

  // Validate existing [chad] section
  if (existingData.chad && typeof existingData.chad !== 'object') {
    throw new Error('Invalid config: [chad] must be a TOML table');
  }

  // Prepare new [chad] section
  const chadSection = {
    ...((existingData.chad as Record<string, unknown>) || {}),
    provider,
    model,
  };

  // Validate the new config
  ConfigSchema.parse(chadSection);

  // Only the provider and the model are written: the other settings keep
  // their place in the file, and a nested table keeps its own header.
  const newContent = setTomlTableKeys(
    existingContent,
    'chad',
    { provider, model },
    renderTomlValue
  );

  // Atomic write
  const tempPath = `${configPath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(tempPath, newContent, { mode: existingMode, encoding: 'utf-8' });
  await rename(tempPath, configPath);

  return configPath;
}

/**
 * Remember a provider and remove the model of the previous one.
 *
 * Both edits are published by a single replacement of the file: a command
 * that reads the configuration between the two writes would send the model
 * of the old provider to the new one.
 */
export async function saveProviderSelection(options: {
  readonly configPath: string;
  readonly provider: string;
}): Promise<string> {
  const target = resolve(options.configPath);
  const provider = options.provider.trim();

  if (!provider) {
    throw new Error('The provider name must not be empty.');
  }
  if (provider.includes('\n') || provider.includes('\r')) {
    throw new Error('The provider name must be a single-line string.');
  }

  let existingContent = '';
  let existingMode = 0o600;

  try {
    const stats = await stat(target);
    existingMode = stats.mode & 0o777;
    existingContent = await readFile(target, 'utf-8');
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error;
    }
    // The file does not exist yet: it is created with the provider.
  }

  // The file must be valid before it is edited: a malformed configuration is
  // reported instead of being replaced.
  if (existingContent.trim() !== '') {
    parseToml(existingContent);
  }

  const newContent = updateTomlTable(
    existingContent,
    'chad',
    { provider },
    ['model'],
    renderTomlValue
  );

  const tempPath = `${target}.tmp.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  await mkdir(dirname(target), { recursive: true });
  await writeFile(tempPath, newContent, { mode: existingMode, encoding: 'utf-8' });
  await rename(tempPath, target);

  return target;
}

/**
 * Write a single key of the `[chad]` section, preserving every other key and
 * any other TOML table in the file.
 */
export async function writeConfigValue(
  configPath: string,
  key: string,
  value: string | number | boolean
): Promise<string> {
  const target = resolve(configPath);

  let existingContent = '';
  let existingMode = 0o600;
  let existingData: Record<string, unknown> = {};

  let exists = true;
  try {
    const stats = await stat(target);
    existingMode = stats.mode & 0o777;
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error;
    }
    exists = false;
  }

  if (exists) {
    // A file that exists must be readable and valid: an unreadable or
    // malformed configuration is reported instead of being replaced.
    existingContent = await readFile(target, 'utf-8');
    existingData = parseToml(existingContent) as Record<string, unknown>;
  }

  if (existingData.chad && typeof existingData.chad !== 'object') {
    throw new Error('Invalid config: [chad] must be a TOML table');
  }

  // The value must satisfy the schema of its key: an invalid setting is
  // reported instead of being written to the file.
  const keySchema = ConfigSchema.shape[key as keyof typeof ConfigSchema.shape];
  if (keySchema) {
    keySchema.parse(value);
  }

  // Only the requested key is written: the other settings keep their place
  // in the file, and a nested table keeps its own header.
  const newContent = setTomlTableKeys(existingContent, 'chad', { [key]: value }, renderTomlValue);

  const tempPath = `${target}.tmp.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  await mkdir(dirname(target), { recursive: true });
  await writeFile(tempPath, newContent, { mode: existingMode, encoding: 'utf-8' });
  await rename(tempPath, target);

  return target;
}

/**
 * Remove a key of the `[chad]` section.
 *
 * The other settings and the other tables of the file are preserved. A key
 * that is not there leaves the file untouched.
 */
export async function removeConfigValue(configPath: string, key: string): Promise<string> {
  const target = resolve(configPath);

  let existingContent = '';
  let existingMode = 0o600;

  try {
    const stats = await stat(target);
    existingMode = stats.mode & 0o777;
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error;
    }
    // Nothing to remove: the file does not exist yet.
    return target;
  }

  existingContent = await readFile(target, 'utf-8');
  const newContent = removeTomlTableKey(existingContent, 'chad', key);

  if (newContent === existingContent) {
    return target;
  }

  const tempPath = `${target}.tmp.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  await mkdir(dirname(target), { recursive: true });
  await writeFile(tempPath, newContent, { mode: existingMode, encoding: 'utf-8' });
  await rename(tempPath, target);

  return target;
}

// ============================================================================
// Read Config File (for inspection)
// ============================================================================
export async function readConfigFile(configPath: string): Promise<Config | null> {
  try {
    const content = await readFile(resolve(configPath), 'utf-8');
    const data = parseToml(content) as Record<string, unknown>;
    const chad = extractChadSection(data);
    const tomlConfig = ConfigSchema.parse(chad);
    return {
      workspaceRoot: '',
      provider: tomlConfig.provider,
      model: tomlConfig.model,
      maxIterations: tomlConfig.maxIterations ?? 10,
      maxRequests: tomlConfig.maxRequests ?? 20,
      maxToolCalls: tomlConfig.maxToolCalls ?? 40,
      maxWallClockSeconds: tomlConfig.maxWallClockSeconds ?? 600,
      maxOutputBytes: tomlConfig.maxOutputBytes ?? 1_000_000,
      logLevel: tomlConfig.logLevel ?? 'INFO',
    };
  } catch {
    return null;
  }
}

function extractChadSection(data: Record<string, unknown>): Record<string, unknown> {
  const chad = data.chad;
  if (chad && typeof chad === 'object' && !Array.isArray(chad)) {
    return chad as Record<string, unknown>;
  }
  return {};
}
