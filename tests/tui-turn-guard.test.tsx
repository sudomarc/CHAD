/**
 * The interface accepts one turn at a time.
 *
 * The credential of the provider is read before the turn is marked as
 * running. A second turn can be submitted during that wait: it must be
 * refused instead of starting a second loop.
 */

import { render } from 'ink-testing-library';
import { describe, expect, it, vi } from 'vitest';
import { TuiApp } from '../src/tui/app.js';

vi.mock('../src/config/credentials.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/config/credentials.js')>();
  return {
    ...actual,
    hasApiKey: vi.fn(async () => {
      // The read of the credential file is slow: the turn is not running
      // yet when the second one is submitted.
      await new Promise((resolve) => setTimeout(resolve, 300));
      return true;
    }),
  };
});

async function waitForFrame(
  lastFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  timeoutMs = 3000
): Promise<string> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const frame = lastFrame() ?? '';
    if (predicate(frame)) {
      return frame;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  throw new Error(`Timed out waiting for frame. Last frame:\n${lastFrame() ?? ''}`);
}

describe('the turn guard', () => {
  it('refuses a second turn while the first one is being prepared', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp workspaceRoot={process.cwd()} providerName="anthropic" model="claude-test" />
    );

    // Ink attaches its stdin listener in an effect, so wait for the mount.
    await new Promise((resolve) => setTimeout(resolve, 50));

    stdin.write('first task');
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');

    // The turn is waiting for the credential: the input is still enabled.
    stdin.write('second task');
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) =>
      value.includes('A turn is already running')
    );
    expect(frame).toContain('first task');
  });
});
