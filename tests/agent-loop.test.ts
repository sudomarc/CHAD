/**
 * Agent loop behaviour: streaming, permission prompts and message history.
 */

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ProviderError, Task } from '../src/domain/contracts.js';
import type { Message, ToolCallId, ToolResult } from '../src/domain/contracts.js';
import type { RuntimeEvent } from '../src/domain/events.js';
import type { ModelResponse, Provider, StreamChunk, ToolSchema } from '../src/gateway/contracts.js';
import { AgentLoop } from '../src/runtime/loop.js';
import type { PermissionRequest } from '../src/runtime/loop.js';
import { ConfiguredPermissionPolicy } from '../src/runtime/permissions/policy.js';
import { DEFAULT_SANDBOX_POLICY } from '../src/runtime/permissions/sandbox.js';
import { BaseTool, ToolRegistry } from '../src/runtime/tools/base.js';
import type { ToolContext } from '../src/runtime/tools/base.js';

// ============================================================================
// Test doubles
// ============================================================================

class EchoTool extends BaseTool {
  constructor() {
    super({
      name: 'echo',
      description: 'Echo the given text',
      inputSchema: z.object({ text: z.string() }),
      risk: 'read',
      permission: 'ask',
      timeoutSeconds: 5,
    });
  }

  protected async execute(args: unknown, _context: ToolContext): Promise<ToolResult> {
    const { text } = args as { text: string };
    return { toolCallId: '' as ToolCallId, name: 'echo', output: text };
  }
}

/** Provider that replays a scripted list of responses. */
class ScriptedProvider implements Provider {
  readonly name = 'scripted';
  readonly calls: Message[][] = [];

  constructor(private readonly script: ModelResponse[]) {}

  capabilitiesFor() {
    return {
      model: 'scripted-model',
      provider: this.name,
      streaming: true,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  async request(_model: string, messages: readonly Message[], _tools: readonly ToolSchema[]) {
    this.calls.push([...messages]);
    const next = this.script.shift();
    if (!next) {
      throw new Error('ScriptedProvider ran out of responses');
    }
    return next;
  }

  async *streamRequest(
    _model: string,
    messages: readonly Message[],
    _tools: readonly ToolSchema[]
  ): AsyncIterable<StreamChunk> {
    this.calls.push([...messages]);
    const next = this.script.shift();
    if (!next) {
      throw new Error('ScriptedProvider ran out of responses');
    }

    const words = next.content.split(' ');
    for (const [index, word] of words.entries()) {
      yield { type: 'content', text: index < words.length - 1 ? `${word} ` : word };
    }
    for (const toolCall of next.toolCalls) {
      yield { type: 'tool_call', toolCall };
    }
  }
}

/** Provider that has no native stream: it only answers with a response. */
class CompletedResponseProvider implements Provider {
  readonly name = 'completed';

  constructor(private readonly script: ModelResponse[]) {}

  capabilitiesFor() {
    return {
      model: 'scripted-model',
      provider: this.name,
      streaming: false,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  async request(_model: string, messages: readonly Message[], _tools: readonly ToolSchema[]) {
    this.calls.push([...messages]);
    const next = this.script.shift();
    if (!next) {
      throw new Error('CompletedResponseProvider ran out of responses');
    }
    return next;
  }

  readonly calls: Message[][] = [];
}

/** Provider that cannot call tools: it declares it. */
class NoToolCallingProvider implements Provider {
  readonly name = 'no-tools';
  readonly receivedTools: ToolSchema[][] = [];

  capabilitiesFor() {
    return {
      model: 'no-tools-model',
      provider: this.name,
      streaming: false,
      toolCalling: false,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  async request(
    _model: string,
    _messages: readonly Message[],
    tools: readonly ToolSchema[]
  ): Promise<ModelResponse> {
    this.receivedTools.push([...tools]);
    return {
      content: 'plain answer',
      toolCalls: [],
      stopReason: 'end_turn',
      model: 'no-tools-model',
    };
  }
}

/**
 * Provider that declares that it cannot stream, although it has the
 * method: the runtime must believe the declaration.
 */
class DeclaresNoStreamingProvider implements Provider {
  readonly name = 'no-streaming';
  requests = 0;

  capabilitiesFor() {
    return {
      model: 'no-streaming-model',
      provider: this.name,
      streaming: false,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  async request(): Promise<ModelResponse> {
    this.requests++;
    return {
      content: 'plain answer',
      toolCalls: [],
      stopReason: 'end_turn',
      model: 'no-streaming-model',
    };
  }

  async *streamRequest(): AsyncIterable<StreamChunk> {
    yield { type: 'content', text: 'a chunk the provider did not announce' };
  }
}

/** Provider that fails with a normalized failure. */
class FailingProvider implements Provider {
  readonly name = 'failing';

  capabilitiesFor() {
    return {
      model: 'failing-model',
      provider: this.name,
      streaming: false,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  async request(): Promise<ModelResponse> {
    throw new ProviderError('the key was refused', 'failing', 401, undefined, 'authentication');
  }
}

/** Tool that changes a file and carries the change in its result. */
class WriteToolDouble extends BaseTool {
  constructor() {
    super({
      name: 'write',
      description: 'Write a file',
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      risk: 'write',
      permission: 'ask',
      timeoutSeconds: 5,
    });
  }

  protected async execute(args: unknown, _context: ToolContext): Promise<ToolResult> {
    const { path, content } = args as { path: string; content: string };
    return {
      toolCallId: '' as ToolCallId,
      name: 'write',
      output: `Written ${path}`,
      diff: { path, before: 'one\n', after: content },
    };
  }
}

/** Provider that streams a tool call with malformed JSON arguments. */ class MalformedArgumentsProvider
  implements Provider
{
  readonly name = 'malformed';

  capabilitiesFor() {
    return {
      model: 'malformed-model',
      provider: this.name,
      streaming: true,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  async request(): Promise<ModelResponse> {
    return { content: 'unused', toolCalls: [], stopReason: 'end_turn', model: 'malformed-model' };
  }

  async *streamRequest(): AsyncIterable<StreamChunk> {
    yield {
      type: 'tool_call_delta',
      toolCallId: 'call-1',
      partial: { name: 'echo' },
      argumentsDelta: '{"text": ',
    };
  }
}

/**
 * Provider that streams a complete tool call whose arguments are invalid.
 *
 * The Anthropic adapter reports the malformed arguments this way: the call
 * is complete, but it carries an error and must not be executed.
 */
class RefusedToolCallProvider implements Provider {
  readonly name = 'refused';

  capabilitiesFor() {
    return {
      model: 'refused-model',
      provider: this.name,
      streaming: true,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  async request(): Promise<ModelResponse> {
    return { content: 'unused', toolCalls: [], stopReason: 'end_turn', model: 'refused-model' };
  }

  async *streamRequest(): AsyncIterable<StreamChunk> {
    yield {
      type: 'tool_call',
      toolCall: {
        id: 'call-refused',
        name: 'echo',
        arguments: {},
        error: "Invalid tool arguments for 'echo': the arguments are not valid JSON",
      },
    };
  }
}

/** Provider whose stream never produces a chunk. */
class StalledProvider implements Provider {
  readonly name = 'stalled';

  capabilitiesFor() {
    return {
      model: 'stalled-model',
      provider: this.name,
      streaming: true,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  async request(): Promise<ModelResponse> {
    return { content: 'unused', toolCalls: [], stopReason: 'end_turn', model: 'stalled-model' };
  }

  async *streamRequest(): AsyncIterable<StreamChunk> {
    await new Promise(() => {
      // Never resolves: the provider stalls after the request.
    });
  }
}

/** Provider whose completed answer never comes. */
class StalledCompletedProvider implements Provider {
  readonly name = 'stalled-completed';

  capabilitiesFor() {
    return {
      model: 'stalled-completed-model',
      provider: this.name,
      streaming: false,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  async request(): Promise<ModelResponse> {
    await new Promise(() => {
      // Never resolves: the provider never answers.
    });
    return {
      content: 'unused',
      toolCalls: [],
      stopReason: 'end_turn',
      model: 'stalled-completed-model',
    };
  }
}

/**
 * Provider that announces a tool call and then waits.
 *
 * The user can cancel while the provider is still sending its answer: the
 * announced call must not run.
 */
class SlowToolProvider implements Provider {
  readonly name = 'slow-tool';
  /**
   * Resolves when the runtime has received the announced call.
   *
   * The test waits for this signal instead of a timer: the cancellation
   * must arrive while the provider is still sending its answer, and a
   * timer says nothing about where the runtime is.
   */
  readonly announced: Promise<void>;
  private announce!: () => void;

  constructor() {
    this.announced = new Promise((resolve) => {
      this.announce = resolve;
    });
  }

  capabilitiesFor() {
    return {
      model: 'slow-tool-model',
      provider: this.name,
      streaming: true,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  async request(): Promise<ModelResponse> {
    return { content: 'unused', toolCalls: [], stopReason: 'end_turn', model: 'slow-tool-model' };
  }

  async *streamRequest(): AsyncIterable<StreamChunk> {
    yield {
      type: 'tool_call',
      toolCall: { id: 'call-slow', name: 'echo', arguments: { text: 'should not run' } },
    };
    // The generator resumes here when the runtime asks for the next
    // chunk: the announced call has been received by then.
    this.announce();
    await new Promise((resolve) => setTimeout(resolve, 50));
    yield { type: 'content', text: 'too late' };
  }
}

/** Provider whose stream fails in the middle of the answer. */
class FailingStreamProvider implements Provider {
  readonly name = 'failing-stream';

  capabilitiesFor() {
    return {
      model: 'failing-stream-model',
      provider: this.name,
      streaming: true,
      toolCalling: true,
      vision: false,
      structuredOutput: false,
      maxTokens: 1024,
      contextWindow: 4096,
    };
  }

  async request(): Promise<ModelResponse> {
    return {
      content: 'unused',
      toolCalls: [],
      stopReason: 'end_turn',
      model: 'failing-stream-model',
    };
  }

  async *streamRequest(): AsyncIterable<StreamChunk> {
    yield { type: 'content', text: 'partial answer' };
    throw new Error('the connection was closed');
  }
}

function response(content: string, toolCalls: ModelResponse['toolCalls'] = []): ModelResponse {
  return {
    content,
    toolCalls,
    stopReason: toolCalls.length > 0 ? 'tool_use' : 'end_turn',
    model: 'scripted-model',
  };
}

function createRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(new EchoTool());
  return registry;
}

const limits = {
  maxIterations: 5,
  maxRequests: 10,
  maxToolCalls: 10,
  maxWallClockSeconds: 30,
  maxOutputBytes: 10_000,
};

// ============================================================================
// Tests
// ============================================================================

describe('AgentLoop streaming', () => {
  it('emits stream chunks and stores the final answer', async () => {
    const events: RuntimeEvent[] = [];
    const provider = new ScriptedProvider([response('hello streaming world')]);
    const task = new Task('task-stream', 'say hello');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      streaming: true,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    const report = await loop.run();

    expect(report.outcome).toBe('completed');
    expect(events.filter((event) => event.type === 'model_stream_chunk')).toHaveLength(3);

    const assistant = task.messages.find((message) => message.role === 'assistant');
    expect(assistant?.content).toBe('hello streaming world');
  });

  it('falls back to the non streaming API when streaming is disabled', async () => {
    const events: RuntimeEvent[] = [];
    const provider = new ScriptedProvider([response('plain answer')]);
    const task = new Task('task-plain', 'say hello');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    const report = await loop.run();

    expect(report.outcome).toBe('completed');
    expect(events.some((event) => event.type === 'model_stream_chunk')).toBe(false);
  });

  it('does not simulate a stream for a provider that has none', async () => {
    const events: RuntimeEvent[] = [];
    // The provider has no native stream: the runtime must ask for a
    // completed response, and must not split it into chunks that the
    // provider never sent.
    const provider = new CompletedResponseProvider([response('plain answer')]);
    const task = new Task('task-no-stream', 'say hello');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      streaming: true,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    const report = await loop.run();

    expect(report.outcome).toBe('completed');
    expect(events.some((event) => event.type === 'model_stream_chunk')).toBe(false);

    const assistant = task.messages.find((message) => message.role === 'assistant');
    expect(assistant?.content).toBe('plain answer');
  });
});

describe('AgentLoop capabilities', () => {
  it('does not send tools to a provider that cannot call them', async () => {
    // The provider declares that it cannot call tools: the runtime must
    // not assume that it can, and must send no tool schema.
    const provider = new NoToolCallingProvider();
    const task = new Task('task-no-tools', 'say hello');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'no-tools-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      streaming: true,
    });

    const report = await loop.run();

    expect(report.outcome).toBe('completed');
    expect(provider.receivedTools).toHaveLength(1);
    expect(provider.receivedTools[0]).toEqual([]);
  });

  it('believes a provider that declares that it cannot stream', async () => {
    const events: RuntimeEvent[] = [];
    // The provider has the method, but it declares that it cannot stream:
    // the runtime asks it for a completed response.
    const provider = new DeclaresNoStreamingProvider();
    const task = new Task('task-declared-no-stream', 'say hello');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'no-streaming-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      streaming: true,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    const report = await loop.run();

    expect(report.outcome).toBe('completed');
    expect(provider.requests).toBe(1);
    expect(events.some((event) => event.type === 'model_stream_chunk')).toBe(false);
  });

  it('reports the kind of a failure of the provider', async () => {
    // The kind is the same for every provider: the report tells a refused
    // key from a rate limit without reading the message of the provider.
    const events: RuntimeEvent[] = [];
    const task = new Task('task-provider-failure', 'say hello');

    const loop = new AgentLoop({
      task,
      provider: new FailingProvider(),
      registry: createRegistry(),
      model: 'failing-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    const report = await loop.run();

    expect(report.outcome).toBe('failed');
    expect(report.error).toContain('authentication');

    const response = events.find((event) => event.type === 'model_response_received');
    expect(response?.payload.error).toContain('authentication');
  });
});

describe('AgentLoop file changes', () => {
  it('carries the change in the event but not in the conversation', async () => {
    const events: RuntimeEvent[] = [];
    const toolCall = {
      id: 'call-1' as ToolCallId,
      name: 'write',
      arguments: { path: 'a.txt', content: 'two\n' },
    };
    const provider = new ScriptedProvider([response('writing', [toolCall]), response('done')]);
    const task = new Task('task-write', 'write the file');

    const registry = new ToolRegistry();
    registry.register(new WriteToolDouble());

    const loop = new AgentLoop({
      task,
      provider,
      registry,
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'write', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    await loop.run();

    const completed = events.find((event) => event.type === 'tool_completed');
    expect(completed?.payload.diff?.before).toBe('one\n');
    expect(completed?.payload.diff?.after).toBe('two\n');

    // The conversation that is sent to the model keeps the summary of the
    // tool: the content of the file is not sent twice.
    const toolMessage = task.messages.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toBe('Written a.txt');
    expect(toolMessage?.content).not.toContain('two');
  });
});

describe('AgentLoop permissions', () => {
  const toolCall = {
    id: 'call-1' as ToolCallId,
    name: 'echo',
    arguments: { text: 'hello' },
  };

  it('executes the tool when the user allows it', async () => {
    const events: RuntimeEvent[] = [];
    const provider = new ScriptedProvider([response('calling echo', [toolCall]), response('done')]);
    const task = new Task('task-allow', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'ask' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      permissionResolver: async () => 'allow',
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    const report = await loop.run();

    expect(report.outcome).toBe('completed');
    expect(report.toolCalls).toBe(1);
    expect(events.some((event) => event.type === 'permission_required')).toBe(true);

    const toolMessage = task.messages.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toBe('hello');
  });

  it('reports the denial to the model when the user refuses', async () => {
    const provider = new ScriptedProvider([
      response('calling echo', [toolCall]),
      response('understood'),
    ]);
    const task = new Task('task-deny', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'ask' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      permissionResolver: async () => 'deny',
    });

    const report = await loop.run();

    expect(report.outcome).toBe('completed');
    // The call was requested (and therefore budgeted) but never executed.
    expect(report.toolCalls).toBe(1);
    expect(report.actions.some((action) => action.kind === 'tool_call')).toBe(false);

    const toolMessage = task.messages.find((message) => message.role === 'tool');
    // The model must see that the call was refused: the next turn is
    // built on it.
    expect(toolMessage?.content).toContain('Permission denied by user');
  });

  it('fails closed when an ask decision has no interactive resolver', async () => {
    const provider = new ScriptedProvider([response('calling echo', [toolCall])]);
    const task = new Task('task-no-resolver', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'ask' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
    });

    const report = await loop.run();

    expect(report.outcome).toBe('waiting_for_permission');
    expect(report.status).toBe('waiting_for_permission');
  });

  it('keeps a policy denial as a waiting outcome', async () => {
    const provider = new ScriptedProvider([response('calling echo', [toolCall])]);
    const task = new Task('task-policy-deny', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'deny' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
    });

    const report = await loop.run();

    expect(report.outcome).toBe('waiting_for_permission');
  });
});

describe('AgentLoop message history', () => {
  it('records the assistant tool call before its tool result', async () => {
    const provider = new ScriptedProvider([
      response('calling echo', [
        { id: 'call-1' as ToolCallId, name: 'echo', arguments: { text: 'hi' } },
      ]),
      response('done'),
    ]);
    const task = new Task('task-history', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
    });

    await loop.run();

    const roles = task.messages.map((message) => message.role);
    const assistantIndex = roles.indexOf('assistant');
    const toolIndex = roles.indexOf('tool');

    expect(assistantIndex).toBeGreaterThanOrEqual(0);
    expect(toolIndex).toBeGreaterThan(assistantIndex);
    expect(task.messages[assistantIndex]?.toolCalls?.[0]?.name).toBe('echo');
  });

  it('starts the conversation with the system prompt then the user turn', async () => {
    const provider = new ScriptedProvider([response('hello')]);
    const task = new Task('task-order', 'say hello');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
    });

    await loop.run();

    // Providers reject a request whose first non-system message is not from
    // the user, so the order is part of the contract.
    expect(task.messages[0]?.role).toBe('system');
    expect(task.messages[1]?.role).toBe('user');
    expect(task.messages[1]?.content).toBe('say hello');
  });

  it('keeps a supplied conversation between the system prompt and the new turn', async () => {
    const provider = new ScriptedProvider([response('second answer')]);
    const task = new Task('task-continue', 'second question');
    task.messages = [
      { id: 'm1', role: 'user', content: 'first question' },
      { id: 'm2', role: 'assistant', content: 'first answer' },
    ];

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
    });

    await loop.run();

    expect(task.messages.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(task.messages[3]?.content).toBe('second question');
  });
});

describe('AgentLoop tool events', () => {
  it('refuses a tool call whose streamed arguments are not valid JSON', async () => {
    const events: RuntimeEvent[] = [];
    const task = new Task('task-malformed', 'run echo');

    const loop = new AgentLoop({
      task,
      provider: new MalformedArgumentsProvider(),
      registry: createRegistry(),
      model: 'malformed-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      streaming: true,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    await loop.run();

    // The call is reported as failed instead of running with empty arguments.
    const completed = events.find((event) => event.type === 'tool_completed');
    expect(completed).toMatchObject({
      type: 'tool_completed',
      payload: { tool: 'echo', ok: false },
    });
    expect(task.results[0]?.error).toMatch(/not valid JSON/);
  });

  it('refuses a complete tool call whose arguments are invalid', async () => {
    const events: RuntimeEvent[] = [];
    const task = new Task('task-refused', 'run echo');

    const loop = new AgentLoop({
      task,
      provider: new RefusedToolCallProvider(),
      registry: createRegistry(),
      model: 'refused-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      streaming: true,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    await loop.run();

    // The call is reported as failed instead of running with empty arguments.
    const completed = events.find((event) => event.type === 'tool_completed');
    expect(completed).toMatchObject({
      type: 'tool_completed',
      payload: { tool: 'echo', ok: false },
    });
    expect(task.results[0]?.error).toMatch(/not valid JSON/);
    expect(task.results[0]?.output).toBeUndefined();
  });

  it('reports an error of the provider stream instead of a completed task', async () => {
    const events: RuntimeEvent[] = [];
    const task = new Task('task-stream-error', 'say hello');

    const loop = new AgentLoop({
      task,
      provider: new FailingStreamProvider(),
      registry: createRegistry(),
      model: 'failing-stream-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      streaming: true,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    const report = await loop.run();

    expect(report.outcome).toBe('failed');
    const failure = events.find((event) => event.type === 'task_failed');
    expect(failure).toBeDefined();
    expect(JSON.stringify(failure)).toContain('the connection was closed');
  });

  it('stops waiting for a provider that stalls once the task is cancelled', async () => {
    const task = new Task('task-stalled', 'run echo');

    const loop = new AgentLoop({
      task,
      provider: new StalledProvider(),
      registry: createRegistry(),
      model: 'stalled-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      streaming: true,
    });

    const running = loop.run();
    await new Promise((resolve) => setTimeout(resolve, 20));
    loop.cancel();

    const report = await running;
    expect(report.outcome).toBe('cancelled');
  });

  it('stops waiting for a completed answer once the task is cancelled', async () => {
    // The provider has no stream: the request of a completed answer must
    // be raced against the cancellation too.
    const task = new Task('task-stalled-completed', 'run echo');

    const loop = new AgentLoop({
      task,
      provider: new StalledCompletedProvider(),
      registry: createRegistry(),
      model: 'stalled-completed-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      streaming: true,
    });

    const running = loop.run();
    await new Promise((resolve) => setTimeout(resolve, 20));
    loop.cancel();

    const report = await running;
    // The run is cancelled, and it is not a failure of the provider.
    expect(report.outcome).toBe('cancelled');
    expect(report.error).not.toMatch(/Provider error/);
  });

  it('does not run a tool that was announced before the cancellation', async () => {
    const task = new Task('task-cancelled-tool', 'run echo');
    const provider = new SlowToolProvider();

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'slow-tool-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      streaming: true,
    });

    const running = loop.run();
    // The cancellation arrives when the runtime has received the
    // announced call and the provider is still sending its answer.
    await provider.announced;
    loop.cancel();

    const report = await running;

    expect(report.outcome).toBe('cancelled');
    // The call did not run: its result is the cancellation.
    expect(task.results[0]?.output).toBeUndefined();
    expect(task.results[0]?.error).toMatch(/Cancelled/);
  });

  it('ends the run when the permission resolver fails', async () => {
    const events: RuntimeEvent[] = [];
    const task = new Task('task-resolver-error', 'run echo');

    const loop = new AgentLoop({
      task,
      provider: new ScriptedProvider([
        response('calling', [{ id: 'call-1', name: 'echo', arguments: { text: 'hello' } }]),
      ]),
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'ask' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      permissionResolver: async () => {
        throw new Error('the prompt is broken');
      },
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    const report = await loop.run();

    expect(report.outcome).toBe('failed');
    expect(report.error).toMatch(/the prompt is broken/);
    // The run ends with a terminal event and every call has a result.
    expect(events.filter((event) => event.type === 'task_failed')).toHaveLength(1);
    expect(task.results[0]?.error).toMatch(/the prompt is broken/);
  });

  it('ends every run with exactly one terminal event', async () => {
    const events: RuntimeEvent[] = [];
    const provider = new ScriptedProvider([response('hello')]);
    const task = new Task('task-terminal-event', 'say hello');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    await loop.run();

    const terminal = events.filter(
      (event) =>
        event.type === 'task_finished' ||
        event.type === 'task_failed' ||
        event.type === 'task_cancelled'
    );
    expect(terminal).toHaveLength(1);
    expect(terminal[0]?.type).toBe('task_finished');
  });

  it('reports a failure when the provider cannot be used', async () => {
    const events: RuntimeEvent[] = [];
    const provider = new ScriptedProvider([]);
    const task = new Task('task-provider-error', 'say hello');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    const report = await loop.run();

    expect(report.outcome).toBe('failed');
    const failure = events.find((event) => event.type === 'task_failed');
    expect(failure).toBeDefined();
  });

  it('answers every announced call when the tool call limit stops the batch', async () => {
    const provider = new ScriptedProvider([
      response('calling echo', [
        { id: 'call-1' as ToolCallId, name: 'echo', arguments: { text: 'one' } },
        { id: 'call-2' as ToolCallId, name: 'echo', arguments: { text: 'two' } },
      ]),
    ]);
    const task = new Task('task-limit', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits: { ...limits, maxToolCalls: 1 },
    });

    const report = await loop.run();

    expect(report.outcome).toBe('stopped');
    // The provider requires a result for every call it announced.
    const announced = task.messages.find((message) => message.toolCalls?.length === 2);
    const results = task.messages.filter((message) => message.role === 'tool');
    expect(announced).toBeDefined();
    expect(results).toHaveLength(2);
    expect(results.map((message) => message.toolCallId)).toEqual(['call-1', 'call-2']);
  });

  it('stamps the tool result with the id of the call that produced it', async () => {
    const provider = new ScriptedProvider([
      response('calling echo', [
        { id: 'call-42' as ToolCallId, name: 'echo', arguments: { text: 'hello' } },
      ]),
      response('done'),
    ]);
    const task = new Task('task-call-id', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
    });

    await loop.run();

    const result = task.results[0];
    expect(result?.toolCallId).toBe('call-42');
    expect(result?.name).toBe('echo');
  });

  it('carries the tool output in the completion event', async () => {
    const events: RuntimeEvent[] = [];
    const provider = new ScriptedProvider([
      response('calling echo', [
        { id: 'call-1' as ToolCallId, name: 'echo', arguments: { text: 'hello' } },
      ]),
      response('done'),
    ]);
    const task = new Task('task-output', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    await loop.run();

    const completed = events.find((event) => event.type === 'tool_completed');
    expect(completed).toMatchObject({
      type: 'tool_completed',
      payload: { tool: 'echo', ok: true, output: 'hello', outputLength: 5 },
    });
  });

  it('truncates the tool output carried by the event', async () => {
    const events: RuntimeEvent[] = [];
    const provider = new ScriptedProvider([
      response('calling echo', [
        { id: 'call-1' as ToolCallId, name: 'echo', arguments: { text: 'x'.repeat(9000) } },
      ]),
      response('done'),
    ]);
    const task = new Task('task-long-output', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'allow' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    await loop.run();

    const completed = events.find((event) => event.type === 'tool_completed');
    if (completed?.type !== 'tool_completed') {
      throw new Error('expected a tool_completed event');
    }
    expect(completed.payload.output?.length).toBe(4000);
    expect(completed.payload.outputLength).toBe(9000);
  });

  it('reports an interactive permission request before the tool runs', async () => {
    const events: RuntimeEvent[] = [];
    const provider = new ScriptedProvider([
      response('calling echo', [
        { id: 'call-1' as ToolCallId, name: 'echo', arguments: { text: 'hello' } },
      ]),
      response('done'),
    ]);
    const task = new Task('task-permission-event', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'ask' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      permissionResolver: async () => 'allow',
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    await loop.run();

    const permission = events.find((event) => event.type === 'permission_required');
    expect(permission).toMatchObject({
      type: 'permission_required',
      payload: { tool: 'echo', decision: 'ask' },
    });
  });

  it('reports a policy denial as a denial', async () => {
    const events: RuntimeEvent[] = [];
    const provider = new ScriptedProvider([
      response('calling echo', [
        { id: 'call-1' as ToolCallId, name: 'echo', arguments: { text: 'hello' } },
      ]),
    ]);
    const task = new Task('task-policy-deny-event', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'deny' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    await loop.run();

    const permission = events.find((event) => event.type === 'permission_required');
    expect(permission).toMatchObject({
      type: 'permission_required',
      payload: { tool: 'echo', decision: 'deny' },
    });
  });

  it('keeps the secrets out of the events of the tools', async () => {
    // The model can put a secret in the arguments of a call. The events
    // are written to the session history and can be read by a client: the
    // secret must not travel with them.
    const events: RuntimeEvent[] = [];
    const provider = new ScriptedProvider([
      response('calling echo', [
        {
          id: 'call-1' as ToolCallId,
          name: 'echo',
          arguments: {
            text: 'hello',
            password: 'hunter2',
            api_key: 'sk-abcdefghijklmnopqrstuvwxyz012345',
            nested: { auth_token: 'the-token' },
          },
        },
      ]),
      response('done'),
    ]);
    const task = new Task('task-secret-arguments', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'ask' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      permissionResolver: async () => 'allow',
      onEvent: {
        emit: async (event) => {
          events.push(event);
        },
      },
    });

    await loop.run();

    const permission = events.find((event) => event.type === 'permission_required');
    const requested = events.find((event) => event.type === 'tool_requested');

    for (const event of [permission, requested]) {
      if (!event) throw new Error('expected the events of the tool');
      const serialized = JSON.stringify(event.payload.arguments);
      expect(serialized).not.toContain('hunter2');
      expect(serialized).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
      expect(serialized).not.toContain('the-token');
      // The arguments that are not secrets are still there.
      expect(serialized).toContain('hello');
    }
  });

  it('gives the tool and the user the real arguments', async () => {
    // The redaction is for the events: the tool must receive what the
    // model asked for, and the user must see the command they approve.
    const seen: unknown[] = [];
    const requests: PermissionRequest[] = [];
    const provider = new ScriptedProvider([
      response('calling echo', [
        {
          id: 'call-1' as ToolCallId,
          name: 'echo',
          arguments: { text: 'the real value', password: 'hunter2' },
        },
      ]),
      response('done'),
    ]);
    const task = new Task('task-real-arguments', 'run echo');

    const loop = new AgentLoop({
      task,
      provider,
      registry: createRegistry(),
      model: 'scripted-model',
      policy: new ConfiguredPermissionPolicy([{ tool: 'echo', decision: 'ask' }]),
      sandboxPolicy: DEFAULT_SANDBOX_POLICY,
      limits,
      permissionResolver: async (request) => {
        requests.push(request);
        return 'allow';
      },
      onEvent: {
        emit: async () => {
          seen.push(1);
        },
      },
    });

    await loop.run();

    // The permission request that the user answers carries the real
    // arguments: a redacted command would hide what it does.
    expect(requests[0]?.arguments).toMatchObject({ text: 'the real value', password: 'hunter2' });
  });
});
