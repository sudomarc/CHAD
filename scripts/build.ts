/**
 * Build script for the CHAD standalone binary.
 *
 * Uses the Bun build API so the `react-devtools-core` stub plugin can be
 * registered (the `bun build` CLI has no plugin flag).
 *
 * Usage: bun run scripts/build.ts [--outfile chad] [--target bun-linux-x64]
 */

import { resolve } from 'node:path';
import { devtoolsStubPlugin } from './bun-plugin-devtools-stub.js';

interface BuildArgs {
  outfile: string;
  target?: string;
  minify: boolean;
}

function parseArgs(argv: string[]): BuildArgs {
  const args: BuildArgs = {
    outfile: 'chad',
    minify: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index] ?? '';

    // Both forms are accepted: `--outfile path` and `--outfile=path`. The
    // second one is the form the shell produces for `--outfile="$path"`.
    const separator = current.indexOf('=');
    const option = separator === -1 ? current : current.slice(0, separator);
    const inlineValue = separator === -1 ? undefined : current.slice(separator + 1);

    if (option === '--outfile') {
      args.outfile = inlineValue ?? argv[index + 1] ?? args.outfile;
      if (inlineValue === undefined) {
        index += 1;
      }
    } else if (option === '--target') {
      args.target = inlineValue ?? argv[index + 1];
      if (inlineValue === undefined) {
        index += 1;
      }
    } else if (option === '--minify') {
      args.minify = true;
    }
  }

  return args;
}

const args = parseArgs(process.argv.slice(2));

const result = await Bun.build({
  entrypoints: [resolve(import.meta.dir, '../src/cli/index.ts')],
  compile: {
    outfile: resolve(import.meta.dir, '..', args.outfile),
    ...(args.target ? { target: args.target as never } : {}),
  },
  minify: args.minify,
  plugins: [devtoolsStubPlugin],
});

if (!result.success) {
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}

console.log(`Built ${args.outfile}`);
