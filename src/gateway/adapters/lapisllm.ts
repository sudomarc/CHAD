/**
 * LapisLLM API adapter (OpenAI-compatible).
 */

import type { ProviderConfig } from '../contracts.js';
import { OpenAICompatibleProvider } from './openai-compatible.js';

const DEFAULT_BASE_URL = 'https://api.lapisllm.com/v1';

export class LapisLLMProvider extends OpenAICompatibleProvider {
  readonly name = 'lapisllm' as const;

  constructor(config: ProviderConfig) {
    super(config, DEFAULT_BASE_URL, 'lapisllm');
    if (!config.apiKey) {
      throw new Error('LapisLLM API key is required (LAPISLLM_API_KEY)');
    }
  }
}
