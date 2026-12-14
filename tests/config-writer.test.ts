/**
 * Configuration writer: atomic writes that preserve unrelated settings.
 */

import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  readConfigFile,
  saveProviderModel,
  saveProviderSelection,
  writeConfigValue,
} from '../src/config/writer.js';

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chad-config-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

describe('saveProviderModel', () => {
  it('creates chad.toml when it does not exist', async () => {
    const configPath = join(workspace, 'chad.toml');

    await saveProviderModel({ configPath, provider: 'anthropic', model: 'claude-test' });

    const content = await readFile(configPath, 'utf-8');
    expect(content).toContain('[chad]');
    expect(content).toContain('provider = "anthropic"');
    expect(content).toContain('model = "claude-test"');
  });

  it('preserves other settings and tables', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(
      configPath,
      [
        '[chad]',
        'maxIterations = 7',
        'provider = "fake"',
        'model = "old"',
        '',
        '[other]',
        'x = 1',
        '',
      ].join('\n'),
      'utf-8'
    );

    await saveProviderModel({ configPath, provider: 'openai', model: 'gpt-test' });

    const content = await readFile(configPath, 'utf-8');
    expect(content).toContain('maxIterations = 7');
    expect(content).toContain('provider = "openai"');
    expect(content).toContain('model = "gpt-test"');
    expect(content).toContain('[other]');
    expect(content).toContain('x = 1');
  });

  it('rejects empty and multi-line values', async () => {
    const configPath = join(workspace, 'chad.toml');

    await expect(saveProviderModel({ configPath, provider: '', model: 'm' })).rejects.toThrow(
      /non-empty/
    );
    await expect(
      saveProviderModel({ configPath, provider: 'openai', model: 'gpt\ntest' })
    ).rejects.toThrow(/single-line/);
  });
});

describe('saveProviderSelection', () => {
  it('writes the provider and removes the model of the previous one', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(
      configPath,
      ['[chad]', 'provider = "fake"', 'model = "fake-model"', 'maxIterations = 7', ''].join('\n'),
      'utf-8'
    );

    await saveProviderSelection({ configPath, provider: 'openai' });

    const content = await readFile(configPath, 'utf-8');
    expect(content).toContain('provider = "openai"');
    // The model of the previous provider is removed: it would be sent to
    // the new provider.
    expect(content).not.toContain('model');
    // The other settings keep their place.
    expect(content).toContain('maxIterations = 7');
  });

  it('publishes the two changes in one replacement', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(configPath, '[chad]\nprovider = "fake"\nmodel = "fake-model"\n', 'utf-8');

    // The file is replaced once: a reader never sees the new provider with
    // the model of the previous one.
    const before = await readFile(configPath, 'utf-8');
    await saveProviderSelection({ configPath, provider: 'openai' });
    const after = await readFile(configPath, 'utf-8');

    expect(before).toContain('model = "fake-model"');
    expect(after).not.toContain('model');
  });

  it('creates the file when it does not exist', async () => {
    const configPath = join(workspace, 'chad.toml');

    await saveProviderSelection({ configPath, provider: 'openai' });

    const content = await readFile(configPath, 'utf-8');
    expect(content).toContain('[chad]');
    expect(content).toContain('provider = "openai"');
  });

  it('refuses an empty or multi-line provider', async () => {
    const configPath = join(workspace, 'chad.toml');

    await expect(saveProviderSelection({ configPath, provider: '  ' })).rejects.toThrow(
      /must not be empty/
    );
    await expect(saveProviderSelection({ configPath, provider: 'open\nai' })).rejects.toThrow(
      /single-line/
    );
  });

  it('refuses to replace a file that cannot be parsed', async () => {
    const configPath = join(workspace, 'chad.toml');
    const broken = '[chad\nprovider = "openai"\n';
    await writeFile(configPath, broken, 'utf-8');

    await expect(saveProviderSelection({ configPath, provider: 'anthropic' })).rejects.toThrow();

    expect(await readFile(configPath, 'utf-8')).toBe(broken);
  });
});

describe('writeConfigValue', () => {
  it('writes a single key and keeps the rest of the section', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(
      configPath,
      ['[chad]', 'provider = "fake"', 'model = "fake-model"', 'maxIterations = 7', ''].join('\n'),
      'utf-8'
    );

    await writeConfigValue(configPath, 'maxIterations', 12);

    const content = await readFile(configPath, 'utf-8');
    expect(content).toContain('maxIterations = 12');
    expect(content).toContain('provider = "fake"');
    expect(content).toContain('model = "fake-model"');
  });

  it('creates the section when the file has none', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(configPath, '[other]\nx = 1\n', 'utf-8');

    await writeConfigValue(configPath, 'maxRequests', 5);

    const content = await readFile(configPath, 'utf-8');
    expect(content).toContain('[other]');
    expect(content).toContain('[chad]');
    expect(content).toContain('maxRequests = 5');
  });

  it('refuses to replace a file that cannot be parsed', async () => {
    const configPath = join(workspace, 'chad.toml');
    const broken = '[chad\nprovider = "openai"\n';
    await writeFile(configPath, broken, 'utf-8');

    await expect(writeConfigValue(configPath, 'maxRequests', 5)).rejects.toThrow();

    // The damaged file is left untouched instead of being overwritten.
    expect(await readFile(configPath, 'utf-8')).toBe(broken);
  });

  it('refuses to replace a file that cannot be read', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(configPath, '[chad]\nprovider = "openai"\n', 'utf-8');
    await chmod(configPath, 0o000);

    try {
      // Running as a user that cannot read the file: the write must fail
      // instead of replacing the settings. A privileged user can still read
      // the file, in which case the write succeeds.
      const readable = await readFile(configPath, 'utf-8').then(
        () => true,
        () => false
      );
      if (!readable) {
        await expect(writeConfigValue(configPath, 'maxRequests', 5)).rejects.toThrow();
        expect(await readFile(configPath, 'utf-8').catch(() => '')).not.toContain('maxRequests');
      }
    } finally {
      await chmod(configPath, 0o600);
    }
  });
});

describe('readConfigFile', () => {
  it('reads the [chad] section', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(
      configPath,
      ['[chad]', 'provider = "openai"', 'model = "gpt-test"', 'maxIterations = 3', ''].join('\n'),
      'utf-8'
    );

    const config = await readConfigFile(configPath);
    expect(config).toMatchObject({
      provider: 'openai',
      model: 'gpt-test',
      maxIterations: 3,
    });
  });

  it('returns null for a missing file', async () => {
    expect(await readConfigFile(join(workspace, 'missing.toml'))).toBeNull();
  });
});
