/**
 * Configuration loader with precedence:
 * 1. Built-in defaults
 * 2. Discovered chad.toml (walk up from workspace)
 * 3. Explicit --config path
 */

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parse } from '@iarna/toml';
import type { Config, TomlConfig } from '../domain/contracts.js';
import { DEFAULT_CONFIG, mergeConfigs, validateConfig } from './schema.js';

const CONFIG_FILENAME = 'chad.toml';

export interface LoadConfigOptions {
  readonly workspaceRoot?: string;
  readonly configPath?: string;
}

export interface ResolvedConfig {
  readonly workspaceRoot: string;
  readonly provider?: string;
  readonly model?: string;
  readonly maxIterations: number;
  readonly maxRequests: number;
  readonly maxToolCalls: number;
  readonly maxWallClockSeconds: number;
  readonly maxOutputBytes: number;
  readonly logLevel: string;
  readonly sources: readonly string[];
  readonly explicitConfigPath?: string;
}

// ============================================================================
// File Discovery
// ============================================================================

/**
 * Find the configuration file of a directory tree.
 *
 * The search walks up from the given directory, so a command started in a
 * subdirectory finds the configuration of the project it belongs to.
 *
 * Only a missing file makes the search continue: an unreadable file is
 * reported, so a write never lands in the configuration of a parent
 * directory by accident.
 */
export async function findConfigFile(startDir: string): Promise<string | null> {
  let currentDir = resolve(startDir);
  const rootDir = resolve('/');

  while (true) {
    const configPath = resolve(currentDir, CONFIG_FILENAME);
    try {
      await readFile(configPath, 'utf-8');
      return configPath;
    } catch (error) {
      if (!isMissingFileError(error)) {
        throw new Error(
          `Could not read ${configPath}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      // The file does not exist: continue up.
    }

    if (currentDir === rootDir) break;
    const parentDir = dirname(currentDir);
    if (parentDir === currentDir) break;
    currentDir = parentDir;
  }

  return null;
}

/** Whether an error means "the file does not exist". */
function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT'
  );
}

async function loadTomlFile(path: string): Promise<Record<string, unknown>> {
  const content = await readFile(path, 'utf-8');
  try {
    return parse(content) as Record<string, unknown>;
  } catch (error) {
    throw new Error(
      `Failed to parse ${path}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function extractChadSection(data: Record<string, unknown>): Record<string, unknown> {
  const chad = data.chad;
  if (chad && typeof chad === 'object' && !Array.isArray(chad)) {
    return chad as Record<string, unknown>;
  }
  return {};
}

// ============================================================================
// Main Load Function
// ============================================================================

export async function loadConfig(options: LoadConfigOptions = {}): Promise<ResolvedConfig> {
  const workspaceRoot = resolve(options.workspaceRoot ?? process.cwd());
  const sources: string[] = [];

  // Start with defaults (TomlConfig)
  let tomlConfig: TomlConfig = { ...DEFAULT_CONFIG };

  // 1. Discover config file (lowest precedence after defaults)
  if (!options.configPath) {
    const discovered = await findConfigFile(workspaceRoot);
    if (discovered) {
      sources.push(discovered);
      const data = await loadTomlFile(discovered);
      const section = extractChadSection(data);
      tomlConfig = mergeConfigs(tomlConfig, validateConfig(section));
    }
  }

  // 2. Explicit config path (highest precedence)
  if (options.configPath) {
    const explicitPath = resolve(options.configPath);
    sources.push(explicitPath);
    const data = await loadTomlFile(explicitPath);
    const section = extractChadSection(data);
    tomlConfig = mergeConfigs(tomlConfig, validateConfig(section));
  }

  // Apply defaults for missing values
  const config: Config = {
    workspaceRoot,
    provider: tomlConfig.provider,
    model: tomlConfig.model,
    maxIterations: tomlConfig.maxIterations ?? DEFAULT_CONFIG.maxIterations!,
    maxRequests: tomlConfig.maxRequests ?? DEFAULT_CONFIG.maxRequests!,
    maxToolCalls: tomlConfig.maxToolCalls ?? DEFAULT_CONFIG.maxToolCalls!,
    maxWallClockSeconds: tomlConfig.maxWallClockSeconds ?? DEFAULT_CONFIG.maxWallClockSeconds!,
    maxOutputBytes: tomlConfig.maxOutputBytes ?? DEFAULT_CONFIG.maxOutputBytes!,
    logLevel: tomlConfig.logLevel ?? DEFAULT_CONFIG.logLevel!,
  };

  return {
    workspaceRoot: config.workspaceRoot,
    provider: config.provider,
    model: config.model,
    maxIterations: config.maxIterations,
    maxRequests: config.maxRequests,
    maxToolCalls: config.maxToolCalls,
    maxWallClockSeconds: config.maxWallClockSeconds,
    maxOutputBytes: config.maxOutputBytes,
    logLevel: config.logLevel,
    sources,
    explicitConfigPath: options.configPath ? resolve(options.configPath) : undefined,
  };
}

// ============================================================================
// Config Path Resolution (for saving)
// ============================================================================

/**
 * Resolve the path of the configuration file to write.
 *
 * An explicit path always wins. Without one, the configuration of the
 * project is used: the search walks up from the workspace root, so a
 * command started in a subdirectory writes to the same file it reads.
 */
export async function resolveConfigPath(options: LoadConfigOptions = {}): Promise<string> {
  const workspaceRoot = resolve(options.workspaceRoot ?? process.cwd());

  if (options.configPath) {
    return resolve(options.configPath);
  }

  const discovered = await findConfigFile(workspaceRoot);
  if (discovered) {
    return discovered;
  }

  // No configuration yet: create it in the workspace root.
  return resolve(workspaceRoot, CONFIG_FILENAME);
}

// ============================================================================
// Config Validation Error Formatting
// ============================================================================

export function formatConfigError(error: Error, configPath?: string): string {
  const prefix = configPath ? `${configPath}: ` : '';
  return `${prefix}${error.message}`;
}
