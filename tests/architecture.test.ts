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

/** Every source file of a directory, recursively. */
async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await sourceFiles(path)));
      continue;
    }
    // The interface is written in `.tsx` files: they are part of the
    // boundary too.
    if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
      files.push(path);
    }
  }

  return files;
}

/**
 * The imports of a file, as the paths they point at.
 *
 * Every form counts: `import ... from '...'`, `import '...'` and the
 * dynamic `import('...')`. A dependency that hides in one of them crosses
 * the boundary as well.
 */
function importsOf(source: string): string[] {
  const imports: string[] = [];
  const patterns = [/from\s+'([^']+)'/g, /import\s+'([^']+)'/g, /import\(\s*'([^']+)'\s*\)/g];

  for (const pattern of patterns) {
    let match = pattern.exec(source);
    while (match) {
      imports.push(match[1] ?? '');
      match = pattern.exec(source);
    }
  }

  return imports;
}

/** The files of a directory that import an adapter of a provider. */
async function adapterImporters(directory: string): Promise<string[]> {
  const files = await sourceFiles(directory);
  const offenders: string[] = [];

  for (const file of files) {
    const source = await readFile(file, 'utf-8');
    for (const specifier of importsOf(source)) {
      if (specifier.includes('gateway/adapters')) {
        offenders.push(`${relative(ROOT, file)} imports ${specifier}`);
      }
    }
  }

  return offenders;
}

describe('the boundaries of the application', () => {
  it('keeps the runtime free of the provider adapters', async () => {
    expect(await adapterImporters(join(SOURCE, 'runtime'))).toEqual([]);
  });

  it('keeps the interface free of the provider adapters', async () => {
    expect(await adapterImporters(join(SOURCE, 'tui'))).toEqual([]);
  });

  it('sees every form of import', () => {
    // The extraction must catch the three forms of import: a named import,
    // a side-effect import and a dynamic import.
    const source = [
      "import { thing } from '../gateway/adapters/openai.js';",
      "import '../gateway/adapters/anthropic.js';",
      "const other = await import('../gateway/adapters/google.js');",
    ].join('\n');

    expect(importsOf(source)).toEqual([
      '../gateway/adapters/openai.js',
      '../gateway/adapters/anthropic.js',
      '../gateway/adapters/google.js',
    ]);
  });
});
