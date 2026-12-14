/**
 * NVIDIA NIM API adapter (OpenAI-compatible).
 */

import type { ProviderConfig } from '../contracts.js';
import { OpenAICompatibleProvider } from './openai-compatible.js';

const DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';

export class NvidiaNIMProvider extends OpenAICompatibleProvider {
  readonly name = 'nvidia' as const;

  constructor(config: ProviderConfig) {
    super(config, DEFAULT_BASE_URL, 'nvidia');
    if (!config.apiKey) {
      throw new Error('NVIDIA API key is required (NVIDIA_API_KEY)');
    }
  }
}
