/**
 * Provider model catalog with pricing and capability metadata.
 * Fetches from models.dev and NVIDIA live inventory.
 */

import type { CatalogModel, ProviderCatalog } from './contracts.js';

const MODELS_DEV_URL = 'https://models.dev/api.json';
const NVIDIA_MODELS_URL = 'https://integrate.api.nvidia.com/v1/models';

export const SUPPORTED_CATALOG_PROVIDERS: Record<string, string> = {
  nvidia: 'NVIDIA NIM',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google Gemini',
  lapisllm: 'LapisLLM',
} as const;

export type CatalogProviderName = keyof typeof SUPPORTED_CATALOG_PROVIDERS;

export class CatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string') {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

function toBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  return null;
}

function toInteger(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === 'string') {
    const n = Number.parseInt(value, 10);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return null;
}

function parseModels(providerData: Record<string, unknown>): Record<string, CatalogModel> {
  const rawModels = providerData.models;
  if (!isRecord(rawModels)) {
    throw new CatalogError('No model list is published for this provider');
  }

  const parsed: Record<string, CatalogModel> = {};
  for (const [modelId, raw] of Object.entries(rawModels)) {
    if (!isRecord(raw)) continue;

    const cost = isRecord(raw.cost) ? raw.cost : {};
    const limit = isRecord(raw.limit) ? raw.limit : {};

    const inputPrice = toNumber(cost.input);
    const outputPrice = toNumber(cost.output);
    const toolCall = toBoolean(raw.tool_call);
    const contextLimit = toInteger(limit.context);

    let priceStatus: 'free' | 'paid' | 'unknown';
    if (inputPrice === null || outputPrice === null) {
      priceStatus = 'unknown';
    } else if (inputPrice === 0 && outputPrice === 0) {
      priceStatus = 'free';
    } else {
      priceStatus = 'paid';
    }

    parsed[modelId] = {
      id: modelId,
      name: String(raw.name ?? modelId),
      inputPrice,
      outputPrice,
      toolCall,
      contextLimit,
      priceStatus,
    };
  }

  return parsed;
}

async function fetchNvidiaInventory(timeoutMs: number): Promise<Set<string>> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(NVIDIA_MODELS_URL, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new CatalogError(`NVIDIA inventory HTTP error (${response.status})`);
    }

    const payload = (await response.json()) as Record<string, unknown>;
    const data = payload.data;
    if (!Array.isArray(data)) {
      throw new CatalogError('NVIDIA inventory response has unexpected format');
    }

    const modelIds = new Set<string>();
    for (const item of data) {
      if (isRecord(item)) {
        const modelId = item.id;
        if (typeof modelId === 'string' && modelId) {
          modelIds.add(modelId);
        }
      }
    }
    return modelIds;
  } catch (error) {
    clearTimeout(timeoutId);
    if (error instanceof CatalogError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new CatalogError('NVIDIA inventory request timeout');
    }
    throw new CatalogError(
      `NVIDIA inventory unavailable: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function fetchModelsDev(timeoutMs: number): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(MODELS_DEV_URL, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new CatalogError(`Models.dev HTTP error (${response.status})`);
    }

    const payload = await response.json();
    if (!isRecord(payload)) {
      throw new CatalogError('Models.dev response has unexpected format');
    }
    return payload;
  } catch (error) {
    clearTimeout(timeoutId);
    if (error instanceof CatalogError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new CatalogError('Models.dev request timeout');
    }
    throw new CatalogError(
      `Models.dev unavailable: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export async function fetchProviderCatalog(
  provider: CatalogProviderName,
  timeoutMs = 12000
): Promise<ProviderCatalog> {
  const providerId = provider.toLowerCase();
  const providerName = SUPPORTED_CATALOG_PROVIDERS[providerId];

  if (!providerName) {
    throw new CatalogError(`Unsupported catalog provider: ${providerId}`);
  }

  if (providerId === 'lapisllm') {
    throw new CatalogError('LapisLLM has no public models.dev catalogue');
  }

  let referenceModels: Record<string, CatalogModel> = {};
  let metadataWarning: string | null = null;

  // Fetch reference metadata from models.dev
  try {
    const metadata = await fetchModelsDev(timeoutMs);
    const providerData = metadata[providerId];
    if (isRecord(providerData)) {
      referenceModels = parseModels(providerData);
    } else {
      metadataWarning = `Models.dev does not publish a catalogue for '${providerId}'`;
    }
  } catch (error) {
    if (providerId !== 'nvidia') {
      throw error;
    }
    metadataWarning = `Pricing metadata unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }

  let liveInventoryVerified: boolean | null = null;
  let warning = metadataWarning;

  if (providerId === 'nvidia') {
    try {
      const liveIds = await fetchNvidiaInventory(timeoutMs);
      liveInventoryVerified = true;

      const models = Array.from(liveIds).map(
        (modelId) =>
          referenceModels[modelId] ?? {
            id: modelId,
            name: modelId,
            inputPrice: null,
            outputPrice: null,
            toolCall: null,
            contextLimit: null,
            priceStatus: 'unknown' as const,
          }
      );

      models.sort((a, b) => {
        const priceOrder = { free: 0, paid: 1, unknown: 2 };
        const pa = priceOrder[a.priceStatus];
        const pb = priceOrder[b.priceStatus];
        if (pa !== pb) return pa - pb;
        return a.name.localeCompare(b.name);
      });

      return {
        provider: providerId,
        providerName,
        models,
        liveInventoryVerified,
        warning: warning ?? null,
      };
    } catch (error) {
      liveInventoryVerified = false;
      const inventoryWarning = `Live NVIDIA inventory unavailable: ${error instanceof Error ? error.message : String(error)}`;
      warning = warning ? `${warning}; ${inventoryWarning}` : inventoryWarning;

      // Fall back to reference models
      const models = Object.values(referenceModels);
      models.sort((a, b) => {
        const priceOrder = { free: 0, paid: 1, unknown: 2 };
        const pa = priceOrder[a.priceStatus];
        const pb = priceOrder[b.priceStatus];
        if (pa !== pb) return pa - pb;
        return a.name.localeCompare(b.name);
      });

      return {
        provider: providerId,
        providerName,
        models,
        liveInventoryVerified,
        warning: warning ?? null,
      };
    }
  }

  // Non-NVIDIA providers: use reference models only
  const models = Object.values(referenceModels);
  models.sort((a, b) => {
    const priceOrder = { free: 0, paid: 1, unknown: 2 };
    const pa = priceOrder[a.priceStatus];
    const pb = priceOrder[b.priceStatus];
    if (pa !== pb) return pa - pb;
    return a.name.localeCompare(b.name);
  });

  if (models.length === 0 && !warning) {
    warning = 'No models are published for this provider';
  }

  return {
    provider: providerId,
    providerName,
    models,
    liveInventoryVerified: null,
    warning: warning ?? null,
  };
}
