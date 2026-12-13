/**
 * TUI application integration: submitting turns and running slash commands.
 */

import { render } from 'ink-testing-library';
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/domain/contracts.js';
import type { ModelResponse, Provider, StreamChunk } from '../src/gateway/contracts.js';
import { FakeProvider } from '../src/gateway/registry.js';
import { TuiApp } from '../src/tui/app.js';

/** Provider that asks for a shell tool call and then answers. */
class ToolCallingProvider implements Provider {
  readonly name = 'tool-caller';
  private served = false;

  capabilitiesFor() {
    return {
      model: 'tool-caller-model',
      provider: this.name,
      streaming: false,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  private nextResponse(): ModelResponse {
    if (!this.served) {
      this.served = true;
      return {
        content: 'running the command',
        toolCalls: [
          {
            id: 'call-1',
            name: 'shell',
            // The command prints a marker that is absent from the arguments,
            // so the test can only pass if the tool *output* is rendered.
            arguments: { command: ['echo', 'chad-output-marker'], timeoutSeconds: 5 },
          },
        ],
        stopReason: 'tool_use',
        model: 'tool-caller-model',
      };
    }

    return {
      content: 'the command finished',
      toolCalls: [],
      stopReason: 'end_turn',
      model: 'tool-caller-model',
    };
  }

  async request(
    _model: string,
    _messages: readonly Message[],
    _tools: readonly unknown[]
  ): Promise<ModelResponse> {
    return this.nextResponse();
  }

  async *streamRequest(): AsyncIterable<StreamChunk> {
    const response = this.nextResponse();
    yield { type: 'content', text: response.content };
    for (const toolCall of response.toolCalls) {
      yield { type: 'tool_call', toolCall };
    }
  }
}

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

/** Ink attaches its stdin listener in an effect, so wait for the mount. */
async function waitForMount(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
}

/**
 * Find a transcript line carrying the tool output.
 *
 * The marker also appears in the rendered tool arguments, so the output line
 * is identified by excluding the `args:` line: only the tool *result* is
 * rendered on a line of its own.
 */
function findOutputLine(frame: string, marker: string): string | undefined {
  return frame
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.includes(marker) && !line.includes('args:'));
}

describe('TuiApp', () => {
  it('runs a turn against the configured provider and shows the answer', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="fake"
        createProvider={() => new FakeProvider()}
      />
    );

    await waitForMount();
    stdin.write('say hello');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('ok'));
    expect(frame).toContain('say hello');
    expect(frame).toContain('ok');
  });

  it('renders the command list for /help', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="fake"
        createProvider={() => new FakeProvider()}
      />
    );

    await waitForMount();
    stdin.write('/help');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('/provider'));
    expect(frame).toContain('/help');
    expect(frame).toContain('/model');
  });

  it('echoes the input in standalone mode without calling a model', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="fake"
        standalone
        createProvider={() => {
          throw new Error('standalone mode must not create a provider');
        }}
      />
    );

    await waitForMount();
    stdin.write('hello standalone');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('Standalone mode'));
    expect(frame).toContain('hello standalone');
  });

  it('reports an unknown slash command', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="fake"
        createProvider={() => new FakeProvider()}
      />
    );

    await waitForMount();
    stdin.write('/does-not-exist');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('Unknown command'));
    expect(frame).toContain('/does-not-exist');
  });

  it('asks for permission before running a tool and runs it when approved', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="tool-caller"
        model="tool-caller-model"
        createProvider={() => new ToolCallingProvider()}
      />
    );

    await waitForMount();
    stdin.write('run the command');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    const promptFrame = await waitForFrame(lastFrame, (value) =>
      value.includes('Permission required · shell')
    );
    expect(promptFrame).toContain('execute');

    stdin.write('y');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('ok · shell'));
    expect(frame).toContain('the command finished');
    // The marker only exists in the command's output, not in its arguments.
    expect(findOutputLine(frame, 'chad-output-marker')).toBeDefined();
  });

  it('denies the tool when the user refuses', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="tool-caller"
        model="tool-caller-model"
        createProvider={() => new ToolCallingProvider()}
      />
    );

    await waitForMount();
    stdin.write('run the command');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes('Permission required · shell'));

    stdin.write('n');

    const frame = await waitForFrame(lastFrame, (value) =>
      value.includes('Permission denied by user')
    );
    expect(frame).toContain('Permission denied by user');
  });

  it('reports a provider that cannot be initialised instead of using the fake model', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="anthropic"
        model="claude-test"
        createProvider={() => {
          throw new Error('Anthropic API key is required (ANTHROPIC_API_KEY)');
        }}
      />
    );

    await waitForMount();
    stdin.write('summarise the project');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) =>
      value.includes('Could not initialise provider')
    );
    expect(frame).toContain('ANTHROPIC_API_KEY');
    // The fake model must not answer on behalf of the failed provider.
    expect(frame).not.toContain('\n ok\n');
  });
});
