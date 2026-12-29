/**
 * Regressions of the 2026-12-29 review, cycle 2: robustness.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateConfig } from '../src/config/schema.js';
import { GrepTool, ReadTool } from '../src/runtime/tools/filesystem.js';

let workspace: string;
const context = () => ({
  workspaceRoot: workspace,
  abortSignal: new AbortController().signal,
});

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chad-review-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

describe('the read tool is bounded', () => {
  it('returns the first lines of a long file and says the rest was cut', async () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n');
    await writeFile(join(workspace, 'long.txt'), lines, 'utf-8');
    const result = await new ReadTool().call({ path: 'long.txt' }, context());
    expect(result.error).toBeUndefined();
    expect(result.output).toContain('line 0');
    expect(result.output).toContain('line 1999');
    expect(result.output).not.toContain('line 2000\n');
    expect(result.output).toMatch(/read truncated/);
    expect(result.truncated).toBe(true);
  });

  it('reads a later window with offset and limit', async () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n');
    await writeFile(join(workspace, 'long.txt'), lines, 'utf-8');
    const result = await new ReadTool().call(
      { path: 'long.txt', offset: 4990, limit: 20 },
      context()
    );
    expect(result.output).toContain('line 4999');
    expect(result.truncated).toBe(false);
  });

  it('cuts a single line without end', async () => {
    await writeFile(join(workspace, 'one-line.txt'), 'x'.repeat(600_000), 'utf-8');
    const result = await new ReadTool().call({ path: 'one-line.txt' }, context());
    expect(result.error).toBeUndefined();
    expect((result.output ?? '').length).toBeLessThan(300_000);
    expect(result.truncated).toBe(true);
  });

  it('keeps unicode text intact', async () => {
    await writeFile(join(workspace, 'unicode.txt'), 'héllo 🌍\ndeuxième ligne\n', 'utf-8');
    const result = await new ReadTool().call({ path: 'unicode.txt' }, context());
    expect(result.output).toContain('héllo 🌍');
    expect(result.output).toContain('deuxième ligne');
  });
});

describe('the search tool is bounded', () => {
  it('does not open a very large file', async () => {
    await writeFile(
      join(workspace, 'big.txt'),
      `needle\n${'x'.repeat(1_100_000)}`,
      'utf-8'
    );
    await writeFile(join(workspace, 'small.txt'), 'needle\n', 'utf-8');
    const result = await new GrepTool().call({ pattern: 'needle' }, context());
    expect(result.output).toContain('small.txt');
    expect(result.output).not.toContain('big.txt');
  });
});

describe('the search tool skips the dependencies', () => {
  it('does not search node_modules', async () => {
    await mkdir(join(workspace, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(join(workspace, 'node_modules', 'pkg', 'index.js'), 'needle\n', 'utf-8');
    await writeFile(join(workspace, 'main.ts'), 'needle\n', 'utf-8');
    const result = await new GrepTool().call({ pattern: 'needle' }, context());
    expect(result.output).toContain('main.ts');
    expect(result.output).not.toContain('node_modules');
  });
});

describe('the configuration budgets are bounded', () => {
  it('refuses a budget without bound from a repository file', () => {
    expect(() => validateConfig({ maxIterations: 1_000_000 })).toThrow();
    expect(() => validateConfig({ maxWallClockSeconds: 31_536_000 })).toThrow();
    expect(() => validateConfig({ maxOutputBytes: 1_000_000_000 })).toThrow();
    expect(validateConfig({ maxIterations: 50 }).maxIterations).toBe(50);
  });
});
