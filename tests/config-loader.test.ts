/**
 * Configuration discovery and loading.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findConfigFile, loadConfig, resolveConfigPath } from '../src/config/loader.js';

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chad-config-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

describe('findConfigFile', () => {
  it('finds the configuration of the project from a subdirectory', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(configPath, '[chad]\nprovider = "fake"\n', 'utf-8');
    const sub = join(workspace, 'src', 'deep');
    await mkdir(sub, { recursive: true });

    expect(await findConfigFile(sub)).toBe(configPath);
  });

  it('returns null when there is no configuration', async () => {
    const isolated = join(workspace, 'isolated');
    await mkdir(isolated, { recursive: true });

    const found = await findConfigFile(isolated);

    if (found) {
      // The discovery walks up: an ancestor configuration of the machine
      // running the tests can be found. It is never inside the workspace.
      expect(found.startsWith(workspace)).toBe(false);
    } else {
      expect(found).toBeNull();
    }
  });
});

describe('resolveConfigPath', () => {
  it('returns the configuration file of the project', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(configPath, '[chad]\nprovider = "fake"\n', 'utf-8');

    expect(await resolveConfigPath({ workspaceRoot: workspace })).toBe(configPath);
  });

  it('returns the workspace file when no configuration exists yet', async () => {
    // The discovery walks up, so the tree of the temporary workspace can
    // contain a configuration of the machine running the tests. The contract
    // is checked in both cases.
    const found = await findConfigFile(workspace);
    const resolved = await resolveConfigPath({ workspaceRoot: workspace });

    if (found) {
      expect(resolved).toBe(found);
    } else {
      expect(resolved).toBe(join(workspace, 'chad.toml'));
    }
  });

  it('gives the explicit path priority', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(configPath, '[chad]\nprovider = "fake"\n', 'utf-8');
    const explicit = join(workspace, 'custom.toml');

    expect(await resolveConfigPath({ workspaceRoot: workspace, configPath: explicit })).toBe(
      explicit
    );
  });
});

describe('loadConfig', () => {
  it('reads the limits of the configuration file', async () => {
    await writeFile(
      join(workspace, 'chad.toml'),
      ['[chad]', 'provider = "fake"', 'model = "fake-model"', 'maxRequests = 1', ''].join('\n'),
      'utf-8'
    );

    const config = await loadConfig({ workspaceRoot: workspace });

    expect(config.provider).toBe('fake');
    expect(config.model).toBe('fake-model');
    expect(config.maxRequests).toBe(1);
  });

  it('reports a malformed configuration file', async () => {
    await writeFile(join(workspace, 'chad.toml'), '[chad\nprovider = "fake"\n', 'utf-8');

    await expect(loadConfig({ workspaceRoot: workspace })).rejects.toThrow(/Failed to parse/);
  });
});
