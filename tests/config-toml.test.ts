/**
 * TOML table handling in the configuration writer.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseToml } from '@iarna/toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  removeTomlTableKey,
  scanTomlDocument,
  scanTomlTables,
  setTomlTableKeys,
} from '../src/config/toml.js';
import { removeConfigValue, saveProviderModel, writeConfigValue } from '../src/config/writer.js';

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chad-toml-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

/** Render a value the way the configuration writer does. */
function render(key: string, value: string | number | boolean): string {
  return `${key} = ${JSON.stringify(value)}`;
}

describe('scanTomlTables', () => {
  it('finds the tables of a document', () => {
    const tables = scanTomlTables(
      ['[chad]', 'provider = "openai"', '', '[other]', 'x = 1'].join('\n')
    );

    expect(tables.map((table) => table.name)).toEqual(['chad', 'other']);
  });

  it('recognises a quoted table name', () => {
    const tables = scanTomlTables(['["chad"]', 'provider = "openai"'].join('\n'));

    expect(tables.map((table) => table.name)).toEqual(['chad']);
  });

  it('ignores a header inside a multi-line string', () => {
    const content = ['notes = """', '[chad]', 'not a table', '"""', '[other]', 'x = 1'].join('\n');

    const tables = scanTomlTables(content);

    expect(tables.map((table) => table.name)).toEqual(['other']);
  });

  it('ignores a delimiter inside a comment', () => {
    const content = ['# example """', '[chad]', 'provider = "openai"'].join('\n');

    const tables = scanTomlTables(content);

    expect(tables.map((table) => table.name)).toEqual(['chad']);
  });

  it('reports nested tables with their dotted name', () => {
    const tables = scanTomlTables(['[chad.limits]', 'max = 1'].join('\n'));

    expect(tables.map((table) => table.name)).toEqual(['chad.limits']);
  });
});

describe('scanTomlDocument', () => {
  it('records the whole range of a multi-line string', () => {
    const content = ['[chad]', 'model = """', 'fake-model', '"""', 'provider = "fake"'].join('\n');

    const document = scanTomlDocument(content);
    const model = document.keys.find((item) => item.key === 'model');

    expect(model?.line).toBe(1);
    expect(model?.endLine).toBe(3);
  });

  it('records the whole range of a multi-line array', () => {
    const content = ['[chad]', 'notes = [', '  "a",', ']', 'provider = "fake"'].join('\n');

    const document = scanTomlDocument(content);
    const notes = document.keys.find((item) => item.key === 'notes');

    expect(notes?.line).toBe(1);
    expect(notes?.endLine).toBe(3);
  });

  it('does not record a key that is inside a multi-line string', () => {
    const content = ['[chad]', 'notes = """', 'model = "fake"', '"""'].join('\n');

    const document = scanTomlDocument(content);

    expect(document.keys.map((item) => item.key)).toEqual(['notes']);
  });

  it('keeps a # that is the content of a multi-line string', () => {
    // The `#` is the content of the string: the closing delimiter must be
    // found, and the tables that follow must not be lost.
    const content = [
      '[chad]',
      "model = '''",
      "name #'''",
      'provider = "fake"',
      '[other]',
      'x = 1',
    ].join('\n');

    const document = scanTomlDocument(content);

    expect(document.tables.map((table) => table.name)).toEqual(['chad', 'other']);
    const model = document.keys.find((item) => item.key === 'model');
    expect(model?.line).toBe(1);
    expect(model?.endLine).toBe(2);
  });

  it('does not end an array on a bracket that is inside a multi-line string', () => {
    const content = [
      'notes = [',
      "'''",
      '] [chad] model = "decoy"',
      "'''",
      ']',
      '[chad]',
      'provider = "fake"',
    ].join('\n');

    const document = scanTomlDocument(content);

    // The decoy is the content of the string: it is not a key.
    expect(document.keys.filter((item) => item.key === 'model')).toEqual([]);
    expect(document.tables.map((table) => table.name)).toEqual(['chad']);
  });

  it('keeps a # that follows an escaped quote', () => {
    // The quote is escaped: the string continues, and the # is its content.
    const content = ['[chad]', 'notes = "a \\" # b"', 'model = "fake"'].join('\n');

    const document = scanTomlDocument(content);

    const notes = document.keys.find((item) => item.key === 'notes');
    expect(notes?.line).toBe(1);
    expect(notes?.endLine).toBe(1);
    expect(notes?.comment).toBe('');
    // The key that follows is still found.
    expect(document.keys.find((item) => item.key === 'model')?.line).toBe(2);
  });
});

describe('setTomlTableKeys', () => {
  it('replaces the value of an existing key', () => {
    const content = ['[chad]', 'provider = "fake"', '', '[other]', 'x = 1', ''].join('\n');

    const result = setTomlTableKeys(content, 'chad', { provider: 'openai' }, render);

    expect(result).toContain('provider = "openai"');
    expect(result).not.toContain('provider = "fake"');
    expect(result).toContain('[other]');
    expect(result).toContain('x = 1');
  });

  it('keeps the other keys of the table', () => {
    const content = ['[chad]', 'provider = "fake"', 'maxIterations = 3', ''].join('\n');

    const result = setTomlTableKeys(content, 'chad', { provider: 'openai' }, render);

    expect(result).toContain('provider = "openai"');
    expect(result).toContain('maxIterations = 3');
  });

  it('keeps the comment of a replaced key', () => {
    const content = ['[chad]', 'provider = "fake" # the provider', ''].join('\n');

    const result = setTomlTableKeys(content, 'chad', { provider: 'openai' }, render);

    expect(result).toContain('provider = "openai" # the provider');
  });

  it('adds a new key to the table', () => {
    const content = ['[chad]', 'provider = "fake"', ''].join('\n');

    const result = setTomlTableKeys(content, 'chad', { model: 'gpt-test' }, render);

    expect(result).toContain('provider = "fake"');
    expect(result).toContain('model = "gpt-test"');
  });

  it('inserts the table before a nested table of the same name', () => {
    const content = ['[chad.limits]', 'max = 1', ''].join('\n');

    const result = setTomlTableKeys(content, 'chad', { provider: 'openai' }, render);

    expect(result.indexOf('[chad]')).toBeLessThan(result.indexOf('[chad.limits]'));
    // The result must still be valid TOML.
    expect(() => parseToml(result)).not.toThrow();
  });

  it('appends the table when it does not exist', () => {
    const content = ['[other]', 'x = 1', ''].join('\n');

    const result = setTomlTableKeys(content, 'chad', { provider: 'openai' }, render);

    expect(result).toContain('[other]');
    expect(result).toContain('[chad]');
    expect(() => parseToml(result)).not.toThrow();
  });

  it('does not mistake a string for a table', () => {
    const content = ['notes = """', '[chad]', '"""', ''].join('\n');

    const result = setTomlTableKeys(content, 'chad', { provider: 'openai' }, render);

    const parsed = parseToml(result) as { notes?: string; chad?: { provider?: string } };
    expect(parsed.notes).toContain('[chad]');
    expect(parsed.chad?.provider).toBe('openai');
  });
});

describe('removeTomlTableKey', () => {
  it('removes the assignment of a key', () => {
    const content = ['[chad]', 'provider = "fake"', 'model = "fake-model"', ''].join('\n');

    const result = removeTomlTableKey(content, 'chad', 'model');

    expect(result).not.toContain('model');
    expect(result).toContain('provider = "fake"');
  });

  it('keeps the other tables', () => {
    const content = ['[chad]', 'model = "fake-model"', '', '[other]', 'x = 1', ''].join('\n');

    const result = removeTomlTableKey(content, 'chad', 'model');

    expect(result).toContain('[other]');
    expect(result).toContain('x = 1');
  });

  it('leaves the document unchanged when the key is not there', () => {
    const content = ['[chad]', 'provider = "fake"', ''].join('\n');

    expect(removeTomlTableKey(content, 'chad', 'model')).toBe(content);
  });

  it('does not remove a key of another table', () => {
    const content = ['[other]', 'model = "other-model"', ''].join('\n');

    expect(removeTomlTableKey(content, 'chad', 'model')).toBe(content);
  });
});

describe('configuration writer with nested tables', () => {
  it('keeps a nested [chad] table and the file valid', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(configPath, ['[chad.limits]', 'max = 1', ''].join('\n'), 'utf-8');

    await writeConfigValue(configPath, 'maxIterations', 5);

    const content = await readFile(configPath, 'utf-8');
    const parsed = parseToml(content) as {
      chad?: { maxIterations?: number; limits?: { max?: number } };
    };
    expect(parsed.chad?.maxIterations).toBe(5);
    expect(parsed.chad?.limits?.max).toBe(1);
  });

  it('does not duplicate a nested table when the provider is written', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(configPath, ['[chad.limits]', 'max = 1', ''].join('\n'), 'utf-8');

    await saveProviderModel({ configPath, provider: 'fake', model: 'fake-model' });

    const content = await readFile(configPath, 'utf-8');
    expect(content.match(/\[chad\.limits\]/g)).toHaveLength(1);
    expect(content.match(/\[chad\]/g)).toHaveLength(1);
    const parsed = parseToml(content) as {
      chad?: { provider?: string; model?: string; limits?: { max?: number } };
    };
    expect(parsed.chad?.provider).toBe('fake');
    expect(parsed.chad?.model).toBe('fake-model');
    expect(parsed.chad?.limits?.max).toBe(1);
  });

  it('keeps a quoted [chad] table working', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(configPath, ['["chad"]', 'provider = "fake"', ''].join('\n'), 'utf-8');

    await saveProviderModel({ configPath, provider: 'openai', model: 'gpt-test' });

    const content = await readFile(configPath, 'utf-8');
    const parsed = parseToml(content) as { chad?: { provider?: string; model?: string } };
    expect(parsed.chad?.provider).toBe('openai');
    expect(parsed.chad?.model).toBe('gpt-test');
  });

  it('refuses a value that does not satisfy the schema', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(configPath, ['[chad]', 'provider = "fake"', ''].join('\n'), 'utf-8');

    await expect(writeConfigValue(configPath, 'maxIterations', 0)).rejects.toThrow();

    const content = await readFile(configPath, 'utf-8');
    expect(content).not.toContain('maxIterations');
  });
});

describe('removeConfigValue', () => {
  it('removes the key of the [chad] table', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(
      configPath,
      ['[chad]', 'provider = "fake"', 'model = "fake-model"', '', '[other]', 'x = 1', ''].join(
        '\n'
      ),
      'utf-8'
    );

    await removeConfigValue(configPath, 'model');

    const content = await readFile(configPath, 'utf-8');
    expect(content).not.toContain('model');
    expect(content).toContain('provider = "fake"');
    expect(content).toContain('[other]');
  });

  it('removes a value that spans several lines', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(
      configPath,
      ['[chad]', 'model = """', 'fake-model', '"""', 'provider = "fake"', ''].join('\n'),
      'utf-8'
    );

    await removeConfigValue(configPath, 'model');

    const content = await readFile(configPath, 'utf-8');
    expect(content).not.toContain('fake-model');
    expect(content).toContain('provider = "fake"');
    expect(() => parseToml(content)).not.toThrow();
  });

  it('leaves a file that does not exist alone', async () => {
    const configPath = join(workspace, 'missing.toml');

    await removeConfigValue(configPath, 'model');

    await expect(readFile(configPath, 'utf-8')).rejects.toThrow();
  });
});

describe('the writer with the values that span several lines', () => {
  it('replaces a multi-line string instead of adding a second key', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(
      configPath,
      ['[chad]', 'model = """', 'fake-model', '"""', 'provider = "fake"', ''].join('\n'),
      'utf-8'
    );

    await writeConfigValue(configPath, 'model', 'gpt-test');

    const content = await readFile(configPath, 'utf-8');
    const parsed = parseToml(content) as { chad?: { model?: string; provider?: string } };
    expect(parsed.chad?.model).toBe('gpt-test');
    expect(parsed.chad?.provider).toBe('fake');
  });

  it('writes a new key after a multi-line array', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(
      configPath,
      ['[chad]', 'notes = [', '  "a",', ']', 'provider = "fake"', ''].join('\n'),
      'utf-8'
    );

    await writeConfigValue(configPath, 'maxIterations', 5);

    const content = await readFile(configPath, 'utf-8');
    const parsed = parseToml(content) as {
      chad?: { maxIterations?: number; notes?: string[]; provider?: string };
    };
    expect(parsed.chad?.maxIterations).toBe(5);
    expect(parsed.chad?.notes).toEqual(['a']);
    expect(parsed.chad?.provider).toBe('fake');
  });

  it('does not mistake a comment for a multi-line string', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(
      configPath,
      ['# example """', '[chad]', 'provider = "fake"', ''].join('\n'),
      'utf-8'
    );

    await writeConfigValue(configPath, 'maxIterations', 5);

    const content = await readFile(configPath, 'utf-8');
    expect(content.match(/\[chad\]/g)).toHaveLength(1);
    const parsed = parseToml(content) as { chad?: { maxIterations?: number } };
    expect(parsed.chad?.maxIterations).toBe(5);
  });

  it('replaces the provider and the model when one of them spans several lines', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(
      configPath,
      ['[chad]', 'provider = """', 'old-provider', '"""', 'model = "old-model"', ''].join('\n'),
      'utf-8'
    );

    await saveProviderModel({ configPath, provider: 'new-provider', model: 'new-model' });

    const content = await readFile(configPath, 'utf-8');
    const parsed = parseToml(content) as { chad?: { provider?: string; model?: string } };
    expect(parsed.chad?.provider).toBe('new-provider');
    expect(parsed.chad?.model).toBe('new-model');
  });

  it('keeps the other tables when a value contains a #', async () => {
    const configPath = join(workspace, 'chad.toml');
    await writeFile(
      configPath,
      ['[chad]', "model = '''", "name #'''", 'provider = "fake"', '[other]', 'x = 1', ''].join(
        '\n'
      ),
      'utf-8'
    );

    await writeConfigValue(configPath, 'model', 'replacement');

    const content = await readFile(configPath, 'utf-8');
    const parsed = parseToml(content) as { chad?: { model?: string }; other?: { x?: number } };
    expect(parsed.chad?.model).toBe('replacement');
    expect(parsed.other?.x).toBe(1);
  });
});
