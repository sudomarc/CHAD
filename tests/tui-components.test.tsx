/**
 * TUI component rendering.
 */

import { render } from 'ink-testing-library';
import { describe, expect, it } from 'vitest';
import { ModelSelector } from '../src/tui/components/ModelSelector.js';
import { PermissionPrompt } from '../src/tui/components/PermissionPrompt.js';
import { StatusBar } from '../src/tui/components/StatusBar.js';
import { Transcript } from '../src/tui/components/Transcript.js';
import type { TranscriptEntry } from '../src/tui/types.js';

describe('Transcript', () => {
  it('shows a hint when the conversation is empty', () => {
    const { lastFrame } = render(<Transcript entries={[]} />);
    expect(lastFrame()).toContain('CHAD is ready');
  });

  it('renders user, assistant, system and error entries', () => {
    const entries: TranscriptEntry[] = [
      { kind: 'user', id: '1', content: 'list the files' },
      { kind: 'assistant', id: '2', content: 'here they are', streaming: false },
      { kind: 'system', id: '3', content: 'Task completed' },
      { kind: 'error', id: '4', content: 'something broke' },
    ];

    const { lastFrame } = render(<Transcript entries={entries} />);
    const frame = lastFrame();

    expect(frame).toContain('list the files');
    expect(frame).toContain('here they are');
    expect(frame).toContain('Task completed');
    expect(frame).toContain('something broke');
  });

  it('renders tool calls with their status and arguments', () => {
    const entries: TranscriptEntry[] = [
      {
        kind: 'tool',
        id: '1',
        toolCallId: 'call-1',
        tool: 'read',
        args: { path: 'README.md' },
        status: 'ok',
        output: 'file contents',
        durationMs: 4,
      },
    ];

    const { lastFrame } = render(<Transcript entries={entries} />);
    const frame = lastFrame();

    expect(frame).toContain('read');
    expect(frame).toContain('README.md');
    expect(frame).toContain('file contents');
  });
});

describe('StatusBar', () => {
  it('shows the provider, model and budget counters', () => {
    const { lastFrame } = render(
      <StatusBar
        provider="openai"
        model="gpt-4.1"
        activity="idle"
        budget={{
          iterations: { used: 1, total: 10 },
          requests: { used: 2, total: 20 },
          toolCalls: { used: 3, total: 40 },
        }}
      />
    );

    const frame = lastFrame();
    expect(frame).toContain('openai');
    expect(frame).toContain('gpt-4.1');
    expect(frame).toContain('1/10');
    expect(frame).toContain('2/20');
    expect(frame).toContain('3/40');
  });
});

describe('PermissionPrompt', () => {
  it('shows the tool, the risk and the arguments', () => {
    const { lastFrame } = render(
      <PermissionPrompt
        request={{
          tool: 'shell',
          toolCallId: 'call-1',
          arguments: { command: 'ls -la' },
          risk: 'execute',
        }}
        onDecision={() => undefined}
      />
    );

    const frame = lastFrame();
    expect(frame).toContain('Permission required');
    expect(frame).toContain('shell');
    expect(frame).toContain('execute');
    expect(frame).toContain('ls -la');
  });
});

describe('ModelSelector', () => {
  it('lists the models with their price status', () => {
    const { lastFrame } = render(
      <ModelSelector
        models={[
          {
            id: 'model-a',
            name: 'model-a',
            inputPrice: 0,
            outputPrice: 0,
            toolCall: true,
            contextLimit: 1000,
            priceStatus: 'free',
          },
          {
            id: 'model-b',
            name: 'model-b',
            inputPrice: 1,
            outputPrice: 2,
            toolCall: true,
            contextLimit: 2000,
            priceStatus: 'paid',
          },
        ]}
        onSelect={() => undefined}
        onCancel={() => undefined}
      />
    );

    const frame = lastFrame();
    expect(frame).toContain('model-a');
    expect(frame).toContain('FREE');
    expect(frame).toContain('model-b');
    expect(frame).toContain('PAID');
  });
});
