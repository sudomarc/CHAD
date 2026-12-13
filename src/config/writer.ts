/**
 * Atomic configuration writer with preservation of existing settings.
 */

import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parse as parseToml, stringify } from '@iarna/toml';
import type { Config } from '../domain/contracts.js';
import { ConfigSchema } from './schema.js';

const _CONFIG_FILENAME = 'chad.toml';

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

  // Check if [chad] section exists in original content
  const hasChadSection = /^\s*\[chad\]\s*(?:#.*)?$/m.test(existingContent);

  // Prepare new [chad] section
  const chadSection = {
    ...((existingData.chad as Record<string, unknown>) || {}),
    provider,
    model,
  };

  // Validate the new config
  ConfigSchema.parse(chadSection);

  // Build new content
  let newContent: string;
  if (!hasChadSection) {
    // No existing [chad] section, append it
    newContent = existingContent;
    if (newContent && !newContent.endsWith('\n')) {
      newContent += '\n';
    }
    if (newContent && !newContent.endsWith('\n\n')) {
      newContent += '\n';
    }
    newContent += '[chad]\n';
    newContent += stringify(chadSection);
    newContent += '\n';
  } else {
    // Replace existing [chad] section
    const lines = existingContent.split('\n');
    const tableStart = lines.findIndex((line) => /^\s*\[chad\]\s*(?:#.*)?$/.test(line));
    if (tableStart === -1) {
      throw new Error('Could not find [chad] section in config');
    }

    // Find end of [chad] section
    let tableEnd = lines.length;
    for (let i = tableStart + 1; i < lines.length; i++) {
      const line = lines[i]!;
      if (/^\s*\[{1,2}[^\]]+\]{1,2}\s*(?:#.*)?$/.test(line)) {
        tableEnd = i;
        break;
      }
    }

    // Preserve non-provider/model settings from existing section
    const preserved: Record<string, unknown> = {};
    const existingChad = (existingData.chad as Record<string, unknown>) || {};
    for (const [key, value] of Object.entries(existingChad)) {
      if (key !== 'provider' && key !== 'model') {
        preserved[key] = value;
      }
    }

    // provider and model are validated non-empty strings at function start
    const newChad: Record<string, string | number | boolean> = { ...preserved } as Record<
      string,
      string | number | boolean
    >;
    newChad.provider = provider;
    newChad.model = model;
    const newChadLines = stringify(newChad)
      .split('\n')
      .filter((l) => l.trim() !== '');

    const newLines = [...lines.slice(0, tableStart + 1), ...newChadLines, ...lines.slice(tableEnd)];
    newContent = newLines.join('\n');
    if (existingContent.endsWith('\n')) {
      newContent += '\n';
    }
  }

  // Atomic write
  const tempPath = `${configPath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(tempPath, newContent, { mode: existingMode, encoding: 'utf-8' });
  await rename(tempPath, configPath);

  return configPath;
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

  const chadSection: Record<string, string | number | boolean> = {
    ...((existingData.chad as Record<string, string | number | boolean>) || {}),
    [key]: value,
  };

  const hasChadSection = /^\s*\[chad\]\s*(?:#.*)?$/m.test(existingContent);

  let newContent: string;
  if (!hasChadSection) {
    newContent = existingContent;
    if (newContent && !newContent.endsWith('\n')) {
      newContent += '\n';
    }
    if (newContent && !newContent.endsWith('\n\n')) {
      newContent += '\n';
    }
    newContent += '[chad]\n';
    newContent += stringify(chadSection);
    newContent += '\n';
  } else {
    const lines = existingContent.split('\n');
    const tableStart = lines.findIndex((line) => /^\s*\[chad\]\s*(?:#.*)?$/.test(line));
    if (tableStart === -1) {
      throw new Error('Could not find [chad] section in config');
    }

    let tableEnd = lines.length;
    for (let i = tableStart + 1; i < lines.length; i++) {
      const line = lines[i]!;
      if (/^\s*\[{1,2}[^\]]+\]{1,2}\s*(?:#.*)?$/.test(line)) {
        tableEnd = i;
        break;
      }
    }

    const newChadLines = stringify(chadSection)
      .split('\n')
      .filter((line) => line.trim() !== '');

    const newLines = [...lines.slice(0, tableStart + 1), ...newChadLines, ...lines.slice(tableEnd)];
    newContent = newLines.join('\n');
    if (existingContent.endsWith('\n')) {
      newContent += '\n';
    }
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
