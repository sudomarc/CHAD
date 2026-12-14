/**
 * Slash command parsing and resolution.
 */

import { describe, expect, it } from 'vitest';
import {
  SLASH_COMMANDS,
  formatCommandHelp,
  parseSlashCommand,
  resolveSlashCommand,
} from '../src/tui/commands.js';

const context = {
  provider: 'openai',
  model: 'gpt-4.1',
  providers: ['fake', 'openai', 'anthropic'],
};

describe('parseSlashCommand', () => {
  it('returns null for regular input', () => {
    expect(parseSlashCommand('do the thing')).toBeNull();
    expect(parseSlashCommand('')).toBeNull();
    expect(parseSlashCommand('   ')).toBeNull();
  });

  it('returns null for a bare slash', () => {
    expect(parseSlashCommand('/')).toBeNull();
    expect(parseSlashCommand('   /   ')).toBeNull();
  });

  it('parses a command without arguments', () => {
    expect(parseSlashCommand('/help')).toEqual({ name: 'help', args: [] });
  });

  it('parses a command with arguments', () => {
    expect(parseSlashCommand('/model gpt-4.1')).toEqual({
      name: 'model',
      args: ['gpt-4.1'],
    });
  });

  it('lowercases the command name and trims whitespace', () => {
    expect(parseSlashCommand('  /Provider  OpenAI ')).toEqual({
      name: 'provider',
      args: ['OpenAI'],
    });
  });
});

describe('resolveSlashCommand', () => {
  it('returns null for non-command input', () => {
    expect(resolveSlashCommand('hello', context)).toBeNull();
  });

  it('resolves the informational commands', () => {
    expect(resolveSlashCommand('/help', context)).toEqual({ kind: 'help' });
    expect(resolveSlashCommand('/status', context)).toEqual({ kind: 'status' });
    expect(resolveSlashCommand('/clear', context)).toEqual({ kind: 'clear' });
    expect(resolveSlashCommand('/exit', context)).toEqual({ kind: 'quit' });
    expect(resolveSlashCommand('/quit', context)).toEqual({ kind: 'quit' });
  });

  it('lists providers without an argument', () => {
    expect(resolveSlashCommand('/provider', context)).toEqual({ kind: 'provider-list' });
  });
  it('selects a known provider', () => {
    expect(resolveSlashCommand('/provider anthropic', context)).toEqual({
      kind: 'provider-select',
      provider: 'anthropic',
    });
  });

  it('rejects an unknown provider', () => {
    const action = resolveSlashCommand('/provider nope', context);
    expect(action?.kind).toBe('error');
    if (action?.kind === 'error') {
      expect(action.message).toContain('nope');
    }
  });

  it('shows the current model when one is configured', () => {
    expect(resolveSlashCommand('/model', context)).toEqual({ kind: 'model-show' });
  });

  it('opens the catalogue picker when no model is configured', () => {
    expect(resolveSlashCommand('/model', { ...context, model: undefined })).toEqual({
      kind: 'model-picker',
    });
    expect(resolveSlashCommand('/models', context)).toEqual({ kind: 'model-picker' });
  });

  it('selects a model', () => {
    expect(resolveSlashCommand('/model o3-mini', context)).toEqual({
      kind: 'model-select',
      model: 'o3-mini',
    });
  });

  it('resolves the session commands', () => {
    expect(resolveSlashCommand('/session', context)).toEqual({ kind: 'session-list' });
    expect(resolveSlashCommand('/session sess-abc', context)).toEqual({
      kind: 'session-select',
      session: 'sess-abc',
    });
  });

  it('resolves the workspace command', () => {
    expect(resolveSlashCommand('/cd /tmp', context)).toEqual({ kind: 'cd', path: '/tmp' });
    expect(resolveSlashCommand('/cd ../other', context)).toEqual({
      kind: 'cd',
      path: '../other',
    });
  });

  it('keeps a path with spaces', () => {
    expect(resolveSlashCommand('/cd /tmp/my project', context)).toEqual({
      kind: 'cd',
      path: '/tmp/my project',
    });
  });

  it('keeps the spaces inside a quoted path', () => {
    expect(resolveSlashCommand('/cd "/tmp/my  project"', context)).toEqual({
      kind: 'cd',
      path: '/tmp/my  project',
    });
  });

  it('removes the quotes around a path', () => {
    expect(resolveSlashCommand('/cd "/tmp/my project"', context)).toEqual({
      kind: 'cd',
      path: '/tmp/my project',
    });
    expect(resolveSlashCommand("/cd '/tmp/my project'", context)).toEqual({
      kind: 'cd',
      path: '/tmp/my project',
    });
  });

  it('refuses a workspace command without a path', () => {
    const action = resolveSlashCommand('/cd', context);
    expect(action?.kind).toBe('error');
    if (action?.kind === 'error') {
      expect(action.message).toContain('/cd <path>');
    }
  });

  it('resolves the configuration command', () => {
    expect(resolveSlashCommand('/config', context)).toEqual({ kind: 'config' });
  });

  it('rejects unknown commands', () => {
    const action = resolveSlashCommand('/nope', context);
    expect(action?.kind).toBe('error');
    if (action?.kind === 'error') {
      expect(action.message).toContain('/nope');
    }
  });
});

describe('formatCommandHelp', () => {
  it('renders every command with its usage', () => {
    const help = formatCommandHelp();
    for (const command of SLASH_COMMANDS) {
      expect(help).toContain(command.usage);
      expect(help).toContain(command.description);
    }
  });

  it('mentions that a provider can be given a key', () => {
    expect(formatCommandHelp()).toMatch(/API key/);
  });
});
