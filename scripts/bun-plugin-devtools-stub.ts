/**
 * Bun build plugin: stub `react-devtools-core`.
 *
 * Ink imports `react-devtools-core` lazily (only when `DEV=true`) but the
 * bundler still has to resolve it. Stubbing the module keeps the compiled
 * binary self-contained and small; React DevTools support is a development
 * convenience and is not required at runtime.
 */

import type { BunPlugin } from 'bun';

export const devtoolsStubPlugin: BunPlugin = {
  name: 'stub-react-devtools-core',
  setup(build) {
    build.onResolve({ filter: /^react-devtools-core$/ }, () => ({
      path: 'react-devtools-core',
      namespace: 'chad-stub',
    }));

    build.onLoad({ filter: /.*/, namespace: 'chad-stub' }, () => ({
      contents: [
        'const devtools = {',
        '  connectToDevTools() {},',
        '};',
        'export default devtools;',
      ].join('\n'),
      loader: 'js',
    }));
  },
};
