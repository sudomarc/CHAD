/**
 * The boundaries between the parts of the application.
 *
 * The rules are the ones of the architecture: the runtime depends on the
 * contracts of the gateway, not on the adapters of the providers. A
 * dependency that crosses a boundary is easy to add and hard to see, so it
 * is checked here.
 */

import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SOURCE = join(ROOT, 'src');

/** Every TypeScript file of a directory, recursively. */
async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await sourceFiles(path)));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(path);
    }
  }

  return files;
}

/** The imports of a file, as the paths they point at. */
function importsOf(source: string): string[] {
  const imports: string[] = [];
  const pattern = /from\s+'([^']+)'/g;
  let match = pattern.exec(source);
  while (match) {
    imports.push(match[1] ?? '');
    match = pattern.exec(source);
  }
  return imports;
}

describe('the boundaries of the application', () => {
  it('keeps the runtime free of the provider adapters', async () => {
    const runtime = join(SOURCE, 'runtime');
    const files = await sourceFiles(runtime);
    const offenders: string[] = [];

    for (const file of files) {
      const source = await readFile(file, 'utf-8');
      for (const specifier of importsOf(source)) {
        if (specifier.includes('gateway/adapters')) {
          offenders.push(`${relative(ROOT, file)} imports ${specifier}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('keeps the interface free of the provider adapters', async () => {
    const tui = join(SOURCE, 'tui');
    const files = await sourceFiles(tui);
    const offenders: string[] = [];

    for (const file of files) {
      const source = await readFile(file, 'utf-8');
      for (const specifier of importsOf(source)) {
        if (specifier.includes('gateway/adapters')) {
          offenders.push(`${relative(ROOT, file)} imports ${specifier}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
