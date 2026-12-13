/**
 * TUI entry point: renders the Ink application.
 */

import { render } from 'ink';
import { createElement } from 'react';
import { TuiApp } from './app.js';

export interface RenderTuiOptions {
  readonly workspaceRoot: string;
  readonly providerName: string;
  readonly model?: string;
  readonly standalone?: boolean;
  /** Configuration file the provider and the model are written to. */
  readonly configPath?: string;
}

export async function renderTui(options: RenderTuiOptions): Promise<void> {
  const instance = render(
    createElement(TuiApp, {
      workspaceRoot: options.workspaceRoot,
      providerName: options.providerName,
      model: options.model,
      standalone: options.standalone,
      configPath: options.configPath,
    }),
    { exitOnCtrlC: true }
  );

  await instance.waitUntilExit();
}

export { TuiApp } from './app.js';
export * from './commands.js';
export * from './permission-broker.js';
export * from './runtime-state.js';
export * from './types.js';
