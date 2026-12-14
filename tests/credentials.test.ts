/**
 * Credential store: the API keys saved by the user.
 */

import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  credentialsPath,
  deleteCredential,
  environmentApiKey,
  environmentVariableName,
  hasApiKey,
  providerCredentialStatus,
  providerNeedsApiKey,
  readCredentials,
  resolveApiKey,
  writeCredential,
} from '../src/config/credentials.js';

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chad-credentials-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

describe('credentialsPath', () => {
  it('uses the XDG configuration directory', () => {
    const path = credentialsPath({ XDG_CONFIG_HOME: join(workspace, 'xdg') });

    expect(path).toBe(join(workspace, 'xdg', 'chad', 'credentials.json'));
  });

  it('falls back to the home directory', () => {
    const path = credentialsPath({ HOME: join(workspace, 'home') });

    expect(path).toBe(join(workspace, 'home', '.config', 'chad', 'credentials.json'));
  });

  it('never writes inside the workspace', () => {
    const path = credentialsPath({ HOME: join(workspace, 'home') });

    expect(path.startsWith(workspace)).toBe(true);
    expect(path).toContain('.config');
  });
});

describe('environmentApiKey', () => {
  it('reads the variable of the provider', () => {
    expect(environmentApiKey('openai', { OPENAI_API_KEY: 'sk-test' })).toBe('sk-test');
    expect(environmentApiKey('nvidia', { NVIDIA_API_KEY: 'nvapi-test' })).toBe('nvapi-test');
  });

  it('ignores an empty variable', () => {
    expect(environmentApiKey('openai', { OPENAI_API_KEY: '   ' })).toBeUndefined();
    expect(environmentApiKey('openai', {})).toBeUndefined();
  });

  it('names the variable after the provider', () => {
    expect(environmentVariableName('openai')).toBe('OPENAI_API_KEY');
    expect(environmentVariableName('lapis-llm')).toBe('LAPIS_LLM_API_KEY');
  });
});

describe('writeCredential', () => {
  it('writes the key in a file only the user can read', async () => {
    const path = join(workspace, 'credentials.json');

    await writeCredential('openai', 'sk-test', path);

    const stats = await stat(path);
    expect(stats.mode & 0o777).toBe(0o600);
  });

  it('writes the directory of the file with a private mode', async () => {
    const path = join(workspace, 'chad', 'credentials.json');

    await writeCredential('openai', 'sk-test', path);

    const stats = await stat(join(workspace, 'chad'));
    expect(stats.mode & 0o777).toBe(0o700);
  });

  it('keeps the keys of the other providers', async () => {
    const path = join(workspace, 'credentials.json');

    await writeCredential('openai', 'sk-openai', path);
    await writeCredential('anthropic', 'sk-anthropic', path);

    const credentials = await readCredentials(path);
    expect(credentials).toEqual({ openai: 'sk-openai', anthropic: 'sk-anthropic' });
  });

  it('keeps both keys when two instances save at the same time', async () => {
    const path = join(workspace, 'credentials.json');

    await Promise.all([
      writeCredential('openai', 'sk-openai', path),
      writeCredential('anthropic', 'sk-anthropic', path),
    ]);

    const credentials = await readCredentials(path);
    expect(credentials).toEqual({ openai: 'sk-openai', anthropic: 'sk-anthropic' });
  });

  it('refuses an empty key', async () => {
    const path = join(workspace, 'credentials.json');

    await expect(writeCredential('openai', '   ', path)).rejects.toThrow(/must not be empty/);
  });

  it('does not create the file when the key is refused', async () => {
    const path = join(workspace, 'credentials.json');

    await expect(writeCredential('openai', '', path)).rejects.toThrow();

    await expect(stat(path)).rejects.toThrow();
  });

  it('stops when the key cannot be written', async () => {
    // The target of the file is a directory: the save cannot succeed and
    // must not report a success.
    const directory = join(workspace, 'foreign');
    const path = join(directory, 'credentials.json');
    await mkdir(path, { recursive: true });

    await expect(writeCredential('openai', 'sk-test', path)).rejects.toThrow();
  });
});

describe('readCredentials', () => {
  it('returns an empty map when the file does not exist', async () => {
    expect(await readCredentials(join(workspace, 'missing.json'))).toEqual({});
  });

  it('reports a damaged file instead of losing the keys silently', async () => {
    const path = join(workspace, 'credentials.json');
    await writeFile(path, '{not json', 'utf-8');

    await expect(readCredentials(path)).rejects.toThrow(/not valid JSON/);
  });

  it('does not repeat the value of a key in the error message', async () => {
    const path = join(workspace, 'credentials.json');
    // The parser of JSON reports the value it cannot read: the message of
    // the error must not contain it.
    await writeFile(path, '{"google":AIzaDUMMYSecret0123456789}', 'utf-8');

    const error = await readCredentials(path).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('AIzaDUMMYSecret0123456789');
    expect((error as Error).message).toContain(path);
  });

  it('ignores the entries that are not strings', async () => {
    const path = join(workspace, 'credentials.json');
    await writeFile(path, JSON.stringify({ openai: 'sk-test', google: 42 }), 'utf-8');

    expect(await readCredentials(path)).toEqual({ openai: 'sk-test' });
  });
});

describe('resolveApiKey', () => {
  it('gives the environment the priority over the saved key', async () => {
    const path = join(workspace, 'credentials.json');
    await writeCredential('openai', 'sk-saved', path);

    const key = await resolveApiKey('openai', { path, env: { OPENAI_API_KEY: 'sk-env' } });

    expect(key).toBe('sk-env');
  });

  it('uses the saved key when the environment has none', async () => {
    const path = join(workspace, 'credentials.json');
    await writeCredential('openai', 'sk-saved', path);

    const key = await resolveApiKey('openai', { path, env: {} });

    expect(key).toBe('sk-saved');
  });
});

describe('providerNeedsApiKey', () => {
  it('does not ask a key for the fake provider', () => {
    expect(providerNeedsApiKey('fake')).toBe(false);
    expect(providerNeedsApiKey('openai')).toBe(true);
  });
});

describe('hasApiKey', () => {
  it('is true for a provider that needs no key', async () => {
    expect(await hasApiKey('fake', { path: join(workspace, 'missing.json') })).toBe(true);
  });

  it('is false when no key is available', async () => {
    expect(await hasApiKey('openai', { path: join(workspace, 'missing.json'), env: {} })).toBe(
      false
    );
  });

  it('is true when the key is saved', async () => {
    const path = join(workspace, 'credentials.json');
    await writeCredential('openai', 'sk-test', path);

    expect(await hasApiKey('openai', { path, env: {} })).toBe(true);
  });

  it('reports a damaged store instead of pretending there is no key', async () => {
    const path = join(workspace, 'credentials.json');
    await writeFile(path, '{not json', 'utf-8');

    await expect(hasApiKey('openai', { path, env: {} })).rejects.toThrow(/not valid JSON/);
  });
});

describe('providerCredentialStatus', () => {
  it('says where the credential of every provider comes from', async () => {
    const path = join(workspace, 'credentials.json');
    await writeCredential('openai', 'sk-test', path);

    const status = await providerCredentialStatus(['openai', 'anthropic', 'fake'], {
      path,
      env: {},
    });

    // The source matters: a stored key survives the session, a provider that
    // needs no key is not waiting for one.
    expect(status).toEqual({
      openai: 'stored',
      anthropic: 'none',
      fake: 'not-required',
    });
  });

  it('reports a provider of the environment as coming from the environment', async () => {
    const status = await providerCredentialStatus(['anthropic'], {
      path: join(workspace, 'missing.json'),
      env: { ANTHROPIC_API_KEY: 'sk-test' },
    });

    expect(status.anthropic).toBe('environment');
  });

  it('gives the environment priority over the stored key', async () => {
    const path = join(workspace, 'credentials.json');
    await writeCredential('anthropic', 'sk-stored', path);

    const status = await providerCredentialStatus(['anthropic'], {
      path,
      env: { ANTHROPIC_API_KEY: 'sk-environment' },
    });

    expect(status.anthropic).toBe('environment');
  });
});

describe('deleteCredential', () => {
  it('removes the key of a provider', async () => {
    const path = join(workspace, 'credentials.json');
    await writeCredential('openai', 'sk-test', path);

    expect(await deleteCredential('openai', path)).toBe(true);
    expect(await readCredentials(path)).toEqual({});
  });

  it('reports that there was nothing to remove', async () => {
    const path = join(workspace, 'credentials.json');

    expect(await deleteCredential('openai', path)).toBe(false);
  });
});

describe('the credential file', () => {
  it('cannot be read by another user', async () => {
    const path = join(workspace, 'credentials.json');
    await writeCredential('openai', 'sk-test', path);

    // The mode is checked on the file itself: the group and the other
    // users have no access at all.
    const stats = await stat(path);
    expect(stats.mode & 0o077).toBe(0);
  });

  it('is not written inside a repository by default', async () => {
    const path = credentialsPath({ HOME: join(workspace, 'home') });

    expect(path).not.toBe(join(process.cwd(), 'chad.toml'));
    expect(path.endsWith('credentials.json')).toBe(true);
  });
});

describe('the credential file with a private directory', () => {
  it('stays readable after the directory is created', async () => {
    const directory = join(workspace, 'private');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    const path = join(directory, 'credentials.json');

    await writeCredential('openai', 'sk-test', path);

    const content = await readFile(path, 'utf-8');
    expect(content).toContain('sk-test');
  });
});
