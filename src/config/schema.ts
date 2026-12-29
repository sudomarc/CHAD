/**
 * Configuration schema using Zod for runtime validation.
 * Mirrors the Python chad.toml structure for compatibility.
 */

import { z } from 'zod';
import type { LogLevel, ProviderName, TomlConfig } from '../domain/contracts.js';

// ============================================================================
// Zod Schema
// ============================================================================

const LogLevelSchema = z.enum(['DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL']);

export const ConfigSchema = z.object({
  provider: z
    .string()
    .optional()
    .describe('Model provider (openai, anthropic, google, nvidia, lapisllm, fake)'),
  model: z.string().optional().describe('Model identifier'),
  maxIterations: z.number().int().positive().max(1000).default(10).describe('Maximum agent loop iterations'),
  maxRequests: z.number().int().positive().max(2000).default(20).describe('Maximum model requests'),
  maxToolCalls: z.number().int().positive().max(5000).default(40).describe('Maximum tool calls'),
  maxWallClockSeconds: z
    .number()
    .positive()
    .max(86_400)
    .default(600)
    .describe('Maximum wall-clock time in seconds'),
  maxOutputBytes: z
    .number()
    .int()
    .positive()
    .max(10_000_000)
    .default(1_000_000)
    .describe('Maximum tool output bytes'),
  logLevel: LogLevelSchema.default('INFO').describe('Log level'),
});

export type ConfigInput = z.input<typeof ConfigSchema>;
export type ConfigOutput = z.output<typeof ConfigSchema>;

// ============================================================================
// Validation Functions
// ============================================================================

export function validateConfig(input: unknown): ConfigOutput {
  return ConfigSchema.parse(input);
}

export function safeValidateConfig(
  input: unknown
): { success: true; data: ConfigOutput } | { success: false; error: z.ZodError } {
  const result = ConfigSchema.safeParse(input);
  if (result.success) {
    return { success: true, data: result.data };
  }
  return { success: false, error: result.error };
}

// ============================================================================
// Default Configuration
// ============================================================================

export const DEFAULT_CONFIG = {
  provider: undefined as string | undefined,
  model: undefined as string | undefined,
  maxIterations: 10,
  maxRequests: 20,
  maxToolCalls: 40,
  maxWallClockSeconds: 600,
  maxOutputBytes: 1_000_000,
  logLevel: 'INFO' as const,
};

// ============================================================================
// Type Guards
// ============================================================================

export function isValidLogLevel(value: string): value is LogLevel {
  return LogLevelSchema.safeParse(value).success;
}

export function isValidProvider(value: string): value is ProviderName {
  const validProviders = ['openai', 'anthropic', 'google', 'nvidia', 'lapisllm', 'fake'];
  return validProviders.includes(value.toLowerCase());
}

// ============================================================================
// Config Merging
// ============================================================================

export function mergeConfigs(base: TomlConfig, override: Partial<TomlConfig>): TomlConfig {
  return {
    ...base,
    ...Object.fromEntries(Object.entries(override).filter(([, v]) => v !== undefined)),
  };
}
