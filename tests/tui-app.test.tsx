/**
 * TUI application integration: submitting turns and running slash commands.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeCredential } from '../src/config/credentials.js';
import { Task } from '../src/domain/contracts.js';
import type { Message } from '../src/domain/contracts.js';
import type {
  ModelResponse,
  Provider,
  ProviderCatalog,
  StreamChunk,
} from '../src/gateway/contracts.js';
import { FakeProvider } from '../src/gateway/registry.js';
import { SessionStore } from '../src/runtime/sessions/store.js';
import { TuiApp } from '../src/tui/app.js';

/** Provider that asks for a shell tool call and then answers. */
class ToolCallingProvider implements Provider {
  readonly name = 'tool-caller';
  private served = false;

  constructor(private readonly command: string[] = ['echo', 'chad-output-marker']) {}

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
            arguments: { command: this.command, timeoutSeconds: 5 },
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

/** Provider that never answers: the turn stays open until it is cancelled. */
class StallingProvider implements Provider {
  readonly name = 'stalling';

  capabilitiesFor() {
    return {
      model: 'stalling-model',
      provider: this.name,
      streaming: true,
      toolCalling: false,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  async request(): Promise<ModelResponse> {
    // The request never settles: only the cancellation ends the turn.
    await new Promise(() => undefined);
    throw new Error('unreachable');
  }

  async *streamRequest(): AsyncIterable<StreamChunk> {
    await new Promise(() => undefined);
  }
}

/** Provider that asks for a write tool call and then answers. */
class WritingProvider implements Provider {
  readonly name = 'writer';
  private served = false;

  capabilitiesFor() {
    return {
      model: 'writer-model',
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
        content: 'writing the file',
        toolCalls: [
          {
            id: 'call-write-1',
            name: 'write',
            arguments: { path: 'a.txt', content: 'one\nTWO\n' },
          },
        ],
        stopReason: 'tool_use',
        model: 'writer-model',
      };
    }

    return {
      content: 'the file is written',
      toolCalls: [],
      stopReason: 'end_turn',
      model: 'writer-model',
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

/** Wait for a condition that is checked outside of the rendered frame. */
async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (condition()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  throw new Error('Timed out waiting for the condition.');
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

  it('applies the limits of the configuration file', async () => {
    // The interface and `chad run` share the same budgets: a limit that the
    // user has saved must not apply to one entry point only.
    const { lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="fake"
        createProvider={() => new FakeProvider()}
        limits={{
          maxIterations: 7,
          maxRequests: 3,
          maxToolCalls: 11,
          maxWallClockSeconds: 42,
          maxOutputBytes: 1234,
        }}
      />
    );

    await waitForMount();

    const frame = lastFrame() ?? '';
    expect(frame).toContain('iterations 0/7');
    expect(frame).toContain('requests 0/3');
    expect(frame).toContain('tools 0/11');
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

  it('cancels a running turn when the user presses escape', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="stalling"
        model="stalling-model"
        createProvider={() => new StallingProvider()}
      />
    );

    await waitForMount();
    stdin.write('wait for me');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    // The turn owns the input while it runs.
    await waitForFrame(lastFrame, (value) => value.includes('Working…'));

    stdin.write('\u001b');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('Task cancelled'));
    expect(frame).toContain('Task cancelled');
    // The input belongs to the user again.
    expect(frame).not.toContain('Working…');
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

describe('TuiApp workspace, sessions and configuration', () => {
  let workspace: string;
  let other: string;
  let store: SessionStore;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'chad-tui-workspace-'));
    other = await mkdtemp(join(tmpdir(), 'chad-tui-other-'));
    store = new SessionStore(join(workspace, 'sessions.db'));
  });

  afterEach(async () => {
    store.close();
    await rm(workspace, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
  });

  /** Submit a slash command and wait for the frame that answers it. */
  async function submit(
    stdin: { write: (data: string) => void },
    lastFrame: () => string | undefined,
    command: string,
    predicate: (frame: string) => boolean
  ): Promise<string> {
    stdin.write(command);
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');
    return await waitForFrame(lastFrame, predicate);
  }

  it('reports the effective configuration without exposing a secret', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={workspace}
        providerName="fake"
        createProvider={() => new FakeProvider()}
        configPath={join(workspace, 'chad.toml')}
        openSessionStore={() => store}
      />
    );

    await waitForMount();

    const frame = await submit(stdin, lastFrame, '/config', (value) =>
      value.includes('provider: fake')
    );

    expect(frame).toContain('workspace:');
    expect(frame).toContain('config file:');
    expect(frame).toContain('limits:');
    expect(frame).toContain('credential:');
    // The configuration never shows the value of a key.
    expect(frame).not.toContain('api_key');
    expect(frame).not.toContain('sk-');
  });

  it('changes the workspace of the tools', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={workspace}
        providerName="fake"
        createProvider={() => new FakeProvider()}
        openSessionStore={() => store}
      />
    );

    await waitForMount();

    const frame = await submit(stdin, lastFrame, `/cd ${other}`, (value) =>
      value.includes('Workspace set to')
    );

    expect(frame).toContain(other);
  });

  it('refuses a task submitted while the workspace is being changed', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={workspace}
        providerName="fake"
        createProvider={() => new FakeProvider()}
        openSessionStore={() => store}
      />
    );

    await waitForMount();

    // The task is submitted before the change of the workspace is committed.
    stdin.write(`/cd ${other}\r`);
    stdin.write('a task\r');

    const frame = await waitForFrame(lastFrame, (value) =>
      value.includes('The workspace is being changed')
    );
    expect(frame).toContain('The workspace is being changed');
  });

  it('refuses a workspace that does not exist', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={workspace}
        providerName="fake"
        createProvider={() => new FakeProvider()}
        openSessionStore={() => store}
      />
    );

    await waitForMount();

    const frame = await submit(stdin, lastFrame, '/cd /does-not-exist-at-all', (value) =>
      value.includes('the directory does not exist')
    );

    expect(frame).toContain('does-not-exist-at-all');
  });

  it('shows the change of a file edit and opens it with ctrl+d', async () => {
    await writeFile(join(workspace, 'a.txt'), 'one\ntwo\n', 'utf-8');

    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={workspace}
        providerName="writer"
        model="writer-model"
        createProvider={() => new WritingProvider()}
        openSessionStore={() => store}
      />
    );

    await waitForMount();

    stdin.write('change the file');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes('Permission required · write'));
    stdin.write('y');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('ok · write'));
    // The change is shown, but folded: the size of the change is visible.
    expect(frame).toContain('diff: a.txt');
    expect(frame).toContain('+1');
    expect(frame).not.toContain('+TWO');

    // Ctrl+D opens the changed lines.
    stdin.write('\u0004');
    const open = await waitForFrame(lastFrame, (value) => value.includes('+TWO'));
    expect(open).toContain('-two');
    expect(open).toContain('@@');
  });

  it('runs the tools in the new workspace', async () => {
    // The command prints the directory it runs in: the output shows the
    // workspace that the tools really use.
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={workspace}
        providerName="tool-caller"
        model="tool-caller-model"
        createProvider={() => new ToolCallingProvider(['pwd'])}
        openSessionStore={() => store}
      />
    );

    await waitForMount();

    await submit(stdin, lastFrame, `/cd ${other}`, (value) => value.includes('Workspace set to'));

    stdin.write('where am i');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes('Permission required · shell'));
    stdin.write('y');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('ok · shell'));
    expect(findOutputLine(frame, other)).toBeDefined();
  });

  it('lists the recorded sessions', async () => {
    const sessionId = store.createSession();
    const task = new Task('task-recorded', 'a recorded task');
    store.saveTask(task, sessionId, 'fake', 'fake-model');

    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={workspace}
        providerName="fake"
        createProvider={() => new FakeProvider()}
        openSessionStore={() => store}
      />
    );

    await waitForMount();

    const frame = await submit(stdin, lastFrame, '/session', (value) =>
      value.includes('Select a session')
    );

    expect(frame).toContain(sessionId);
    expect(frame).toContain('1 task(s)');
  });

  it('records its own turns so they can be resumed later', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={workspace}
        providerName="fake"
        createProvider={() => new FakeProvider()}
        openSessionStore={() => store}
      />
    );

    await waitForMount();
    stdin.write('say hello');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes('ok'));

    const sessions = store.listSessions();
    expect(sessions).toHaveLength(1);

    const tasks = store.listTasks(sessions[0]?.id ?? ('' as never));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.description).toBe('say hello');
  });

  it('restores a recorded conversation without replaying its tool calls', async () => {
    // A recorded turn that called a tool. The tool must not run again when
    // the conversation is restored.
    const sessionId = store.createSession();
    const task = new Task('task-recorded', 'a recorded task');
    task.messages = [
      { id: 'm1', role: 'system', content: 'You are CHAD.' },
      { id: 'm2', role: 'user', content: 'read the file' },
      {
        id: 'm3',
        role: 'assistant',
        content: 'reading',
        toolCalls: [{ id: 'call-1', name: 'read', arguments: { path: 'a.txt' } }],
      },
      { id: 'm4', role: 'tool', content: 'the recorded output', toolCallId: 'call-1' },
    ];
    task.results = [{ toolCallId: 'call-1', name: 'read', output: 'the recorded output' }];
    store.saveTask(task, sessionId, 'fake', 'fake-model');
    for (const message of task.messages) {
      store.saveMessage(task.id, message);
    }
    for (const result of task.results) {
      store.saveToolResult(task.id, result);
    }

    let requests = 0;
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={workspace}
        providerName="fake"
        createProvider={() => {
          requests += 1;
          return new FakeProvider();
        }}
        openSessionStore={() => store}
      />
    );

    await waitForMount();

    // The list of the sessions, then the list of its tasks.
    await submit(stdin, lastFrame, '/session', (value) => value.includes('Select a session'));
    // The list registers its keyboard handler after it is mounted.
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes('Tasks of'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('Session restored'));
    expect(frame).toContain('read the file');
    expect(frame).toContain('the recorded output');
    // The restored tool call is history: it is shown, not dispatched.
    expect(requests).toBe(0);

    // The task is marked as resumed.
    expect(store.listTasks(sessionId)[0]?.resumedAt).toBeInstanceOf(Date);
  });

  it('sends the restored conversation with the next turn', async () => {
    // The provider records the messages it receives: the restored ones must
    // be part of the history of the next turn.
    const sessionId = store.createSession();
    const task = new Task('task-recorded', 'a recorded task');
    task.messages = [
      { id: 'm1', role: 'system', content: 'You are CHAD.' },
      { id: 'm2', role: 'user', content: 'read the file' },
      { id: 'm3', role: 'assistant', content: 'reading' },
    ];
    store.saveTask(task, sessionId, 'fake', 'fake-model');
    for (const message of task.messages) {
      store.saveMessage(task.id, message);
    }

    const received: Message[][] = [];
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={workspace}
        providerName="fake"
        createProvider={() => {
          const provider = new FakeProvider();
          const request = provider.request.bind(provider);
          provider.request = async (model, messages, tools) => {
            received.push([...messages]);
            return request(model, messages, tools);
          };
          return provider;
        }}
        openSessionStore={() => store}
      />
    );

    await waitForMount();

    // The list of the sessions, then the list of its tasks.
    await submit(stdin, lastFrame, '/session', (value) => value.includes('Select a session'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes('Tasks of'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes('Session restored'));

    // The next turn carries the restored conversation.
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('and now the next one');
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes('ok'));

    const messages = received[0] ?? [];
    const contents = messages.map((message) => message.content);
    expect(contents).toContain('read the file');
    expect(contents).toContain('and now the next one');
    // The system prompt comes first, then the user turn.
    expect(messages[0]?.role).toBe('system');
  });

  it('keeps the outcome of the tool calls of the earlier turns', async () => {
    // The first turn calls a tool, the second one does not. The restored
    // conversation is cumulative: the outcome of the tool call must still
    // be there.
    // The provider is shared by the two turns: the second one only answers.
    const provider = new ToolCallingProvider();
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={workspace}
        providerName="tool-caller"
        model="tool-caller-model"
        createProvider={() => provider}
        openSessionStore={() => store}
      />
    );

    await waitForMount();

    // The first turn calls the tool.
    stdin.write('run the command');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes('Permission required · shell'));
    stdin.write('y');
    await waitForFrame(lastFrame, (value) => value.includes('ok · shell'));
    // The turn is over: the next one can start.
    await waitForFrame(lastFrame, (value) => value.includes('completed'));

    // The second turn only answers.
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('another question');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');
    await waitForFrame(lastFrame, (value) => value.includes('the command finished'));

    // The second task holds the whole conversation. It is written when the
    // turn is over: the answer arrives before the task is recorded.
    const sessions = store.listSessions();
    const sessionId = sessions[0]?.id ?? ('' as never);
    await waitFor(() => store.listTasks(sessionId).length === 2);
    expect(store.listTasks(sessionId)).toHaveLength(2);

    // The list of the sessions, then the list of its tasks: the second task
    // is restored.
    await submit(stdin, lastFrame, '/session', (value) => value.includes('Select a session'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes('Tasks of'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\u001b[B');
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('Session restored'));
    // The output of the tool of the first turn is still shown.
    expect(frame).toContain('chad-output-marker');
  });

  it('reports a failure of the restore and leaves the conversation alone', async () => {
    const sessionId = store.createSession();
    const task = new Task('task-recorded', 'a recorded task');
    store.saveTask(task, sessionId, 'fake', 'fake-model');

    const broken = store as unknown as {
      markTaskResumed: (taskId: string) => void;
    };
    broken.markTaskResumed = () => {
      throw new Error('the database is locked');
    };

    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={workspace}
        providerName="fake"
        createProvider={() => new FakeProvider()}
        openSessionStore={() => store}
      />
    );

    await waitForMount();

    await submit(stdin, lastFrame, '/session', (value) => value.includes('Select a session'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes('Tasks of'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) =>
      value.includes('The session cannot be restored')
    );
    expect(frame).toContain('the database is locked');
    // The conversation was not changed: the restore is not announced.
    expect(frame).not.toContain('Session restored');
  });
});

describe('TuiApp provider selection', () => {
  let configHome: string;
  let previousXdg: string | undefined;
  let previousAnthropicKey: string | undefined;

  beforeEach(async () => {
    configHome = await mkdtemp(join(tmpdir(), 'chad-tui-config-'));
    previousXdg = process.env.XDG_CONFIG_HOME;
    previousAnthropicKey = process.env.ANTHROPIC_API_KEY;
    process.env.XDG_CONFIG_HOME = configHome;
    // The key of the environment would hide the prompt of the interface.
    Reflect.deleteProperty(process.env, 'ANTHROPIC_API_KEY');
  });

  afterEach(async () => {
    if (previousXdg === undefined) {
      Reflect.deleteProperty(process.env, 'XDG_CONFIG_HOME');
    } else {
      process.env.XDG_CONFIG_HOME = previousXdg;
    }
    if (previousAnthropicKey === undefined) {
      Reflect.deleteProperty(process.env, 'ANTHROPIC_API_KEY');
    } else {
      process.env.ANTHROPIC_API_KEY = previousAnthropicKey;
    }
    await rm(configHome, { recursive: true, force: true });
  });

  it('shows the interactive list of the providers', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="fake"
        createProvider={() => new FakeProvider()}
      />
    );

    await waitForMount();
    stdin.write('/provider');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('Select a provider'));
    expect(frame).toContain('openai');
    expect(frame).toContain('anthropic');
    // The list says where the credential of every provider comes from.
    expect(frame).toContain('no key');
    // The fake provider needs no key: it is not waiting for one.
    expect(frame).toContain('fake · current · no key needed');
  });

  it('says that a key of the environment is not stored', async () => {
    const previous = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'sk-from-the-environment';

    try {
      const { stdin, lastFrame } = render(
        <TuiApp
          workspaceRoot={process.cwd()}
          providerName="fake"
          createProvider={() => new FakeProvider()}
        />
      );

      await waitForMount();
      stdin.write('/provider');
      await new Promise((resolve) => setTimeout(resolve, 30));
      stdin.write('\r');

      const frame = await waitForFrame(lastFrame, (value) => value.includes('Select a provider'));
      // The key is available, but it comes from the environment: it is not
      // stored, and it disappears with the environment.
      expect(frame).toContain('anthropic · key in the environment');
    } finally {
      if (previous === undefined) {
        Reflect.deleteProperty(process.env, 'ANTHROPIC_API_KEY');
      } else {
        process.env.ANTHROPIC_API_KEY = previous;
      }
    }
  });

  it('asks for the API key of a provider that has none and saves it', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="fake"
        createProvider={() => new FakeProvider()}
      />
    );

    await waitForMount();
    stdin.write('/provider anthropic');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    const prompt = await waitForFrame(lastFrame, (value) =>
      value.includes('API key for anthropic')
    );
    expect(prompt).toContain('credentials.json');
    // The key is never shown while it is typed.
    expect(prompt).not.toContain('sk-test');

    stdin.write('sk-test-key');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('API key saved'));
    expect(frame).toContain("API key saved for 'anthropic'");

    // The key is stored outside the repository, in the file of the user.
    const content = await readFile(join(configHome, 'chad', 'credentials.json'), 'utf-8');
    expect(content).toContain('sk-test-key');
  });

  it('does not ask again for a provider whose key is already saved', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="fake"
        createProvider={() => new FakeProvider()}
      />
    );

    await waitForMount();
    stdin.write('/provider anthropic');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes('API key for anthropic'));
    stdin.write('sk-test-key');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');
    await waitForFrame(lastFrame, (value) => value.includes('API key saved'));

    stdin.write('/provider anthropic');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('Provider set to'));
    expect(frame).not.toContain('API key for anthropic');
  });

  it('asks for the key when a turn starts with a provider that has none', async () => {
    const { stdin, lastFrame } = render(
      <TuiApp workspaceRoot={process.cwd()} providerName="anthropic" model="claude-test" />
    );

    await waitForMount();
    stdin.write('summarise the project');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    const frame = await waitForFrame(lastFrame, (value) => value.includes('API key for anthropic'));
    expect(frame).toContain('Enter it to run the task');
  });

  it('discards the catalogue of a provider that is no longer selected', async () => {
    // The catalogue of the first provider arrives after the user chose
    // another one: the late answer must not open the list of its models.
    await writeCredential('anthropic', 'sk-test', join(configHome, 'chad', 'credentials.json'));

    let releaseCatalog: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });

    const fetchCatalog = async (name: string): Promise<ProviderCatalog> => {
      if (name === 'anthropic') {
        await pending;
        return {
          provider: 'anthropic',
          providerName: 'Anthropic',
          models: [
            {
              id: 'claude-late',
              name: 'Claude late',
              inputPrice: null,
              outputPrice: null,
              toolCall: true,
              contextLimit: null,
              priceStatus: 'paid',
            },
          ],
          liveInventoryVerified: null,
          warning: null,
        };
      }
      return {
        provider: 'openai',
        providerName: 'OpenAI',
        models: [],
        liveInventoryVerified: null,
        warning: null,
      };
    };

    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="fake"
        createProvider={() => new FakeProvider()}
        fetchCatalog={fetchCatalog}
      />
    );

    await waitForMount();
    stdin.write('/provider anthropic');
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');
    await new Promise((resolve) => setTimeout(resolve, 50));

    // The provider changes while the catalogue of the first one is loading.
    stdin.write('/provider openai');
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');

    await waitForFrame(lastFrame, (value) => value.includes("Provider set to 'openai'"));

    releaseCatalog?.();
    await new Promise((resolve) => setTimeout(resolve, 100));

    const frame = lastFrame() ?? '';
    expect(frame).not.toContain('Select a model');
    expect(frame).not.toContain('claude-late');
  });
});

describe('TuiApp turn and provider changes', () => {
  it('abandons a turn whose provider changed while it was prepared', async () => {
    // The provider is built slowly: the user changes the provider before
    // the turn can start.
    let releaseProvider: (() => void) | undefined;
    const pendingProvider = new Promise<Provider>((resolve) => {
      releaseProvider = () => resolve(new FakeProvider());
    });

    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="anthropic"
        model="claude-test"
        createProvider={async () => pendingProvider}
      />
    );

    await waitForMount();
    stdin.write('summarise the project');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    // The turn is waiting for its provider: the provider is changed.
    stdin.write('/provider fake');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');
    await waitForFrame(lastFrame, (value) => value.includes("Provider set to 'fake'"));

    releaseProvider?.();

    const frame = await waitForFrame(lastFrame, (value) =>
      value.includes('The provider changed: the task was not started')
    );
    // The turn of the old provider did not run.
    expect(frame).not.toContain('ok');
  });

  it('does not open the model list when a late catalogue arrives during a turn', async () => {
    let releaseCatalog: (() => void) | undefined;
    const pendingCatalog = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });

    let releaseProvider: (() => void) | undefined;
    const pendingProvider = new Promise<Provider>((resolve) => {
      releaseProvider = () => resolve(new FakeProvider());
    });

    const fetchCatalog = async (): Promise<ProviderCatalog> => {
      await pendingCatalog;
      return {
        provider: 'fake',
        providerName: 'Fake',
        models: [
          {
            id: 'late-model',
            name: 'Late model',
            inputPrice: null,
            outputPrice: null,
            toolCall: false,
            contextLimit: null,
            priceStatus: 'free',
          },
        ],
        liveInventoryVerified: null,
        warning: null,
      };
    };

    const { stdin, lastFrame } = render(
      <TuiApp
        workspaceRoot={process.cwd()}
        providerName="fake"
        createProvider={async () => pendingProvider}
        fetchCatalog={fetchCatalog}
      />
    );

    await waitForMount();
    stdin.write('/models');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    // The catalogue is loading: a turn starts and owns the input.
    stdin.write('a task');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stdin.write('\r');

    releaseCatalog?.();
    await new Promise((resolve) => setTimeout(resolve, 100));

    const frame = lastFrame() ?? '';
    // The list of the models must not take the input from the turn.
    expect(frame).not.toContain('Select a model');
    expect(frame).not.toContain('late-model');
    expect(frame).toContain('arrived while a task was running');

    // The turn is finished before the test returns.
    releaseProvider?.();
    await waitForFrame(lastFrame, (value) => value.includes('Task '));
  });
});
