/**
 * Slash command parsing and resolution.
 *
 * Commands are resolved to declarative actions; the Ink application performs
 * the side effects (network calls, config writes, quitting).
 */

export interface SlashCommandDefinition {
  readonly name: string;
  readonly description: string;
  readonly usage: string;
}

export const SLASH_COMMANDS: readonly SlashCommandDefinition[] = [
  { name: 'help', description: 'Show the available commands', usage: '/help' },
  {
    name: 'provider',
    description: 'Pick a provider and set its API key',
    usage: '/provider [name]',
  },
  { name: 'model', description: 'Show or switch the model', usage: '/model [id]' },
  {
    name: 'models',
    description: 'Browse the model catalogue of the current provider',
    usage: '/models',
  },
  { name: 'status', description: 'Show runtime status and budgets', usage: '/status' },
  {
    name: 'session',
    description: 'List the recorded sessions and resume one',
    usage: '/session [id]',
  },
  { name: 'cd', description: 'Change the workspace of the tools', usage: '/cd <path>' },
  {
    name: 'config',
    description: 'Show the effective configuration',
    usage: '/config',
  },
  { name: 'clear', description: 'Clear the conversation', usage: '/clear' },
  { name: 'exit', description: 'Quit CHAD', usage: '/exit' },
];

export interface ParsedCommand {
  readonly name: string;
  readonly args: string[];
}

export type SlashAction =
  | { readonly kind: 'help' }
  | { readonly kind: 'status' }
  | { readonly kind: 'clear' }
  | { readonly kind: 'quit' }
  | { readonly kind: 'provider-list' }
  | { readonly kind: 'provider-select'; readonly provider: string }
  | { readonly kind: 'model-show' }
  | { readonly kind: 'model-picker' }
  | { readonly kind: 'model-select'; readonly model: string }
  | { readonly kind: 'session-list' }
  | { readonly kind: 'session-select'; readonly session: string }
  | { readonly kind: 'cd'; readonly path: string }
  | { readonly kind: 'config' }
  | { readonly kind: 'error'; readonly message: string };

export interface SlashCommandContext {
  readonly provider: string;
  readonly model?: string;
  readonly providers: readonly string[];
}

/** Parse a slash command. Returns null when the input is not a command. */
export function parseSlashCommand(input: string): ParsedCommand | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) {
    return null;
  }

  const body = trimmed.slice(1);
  if (!body.trim()) {
    return null;
  }

  const parts = body.trim().split(/\s+/);
  const name = (parts[0] ?? '').toLowerCase();
  if (!name) {
    return null;
  }

  return { name, args: parts.slice(1) };
}

/** Resolve a slash command into an action, or null when it is not a command. */
export function resolveSlashCommand(
  input: string,
  context: SlashCommandContext
): SlashAction | null {
  const parsed = parseSlashCommand(input);
  if (!parsed) {
    return null;
  }

  const argument = parsed.args[0];

  switch (parsed.name) {
    case 'help':
      return { kind: 'help' };

    case 'status':
      return { kind: 'status' };

    case 'clear':
      return { kind: 'clear' };

    case 'exit':
    case 'quit':
      return { kind: 'quit' };

    case 'provider': {
      if (!argument) {
        return { kind: 'provider-list' };
      }
      const provider = argument.toLowerCase();
      if (!context.providers.includes(provider)) {
        return {
          kind: 'error',
          message: `Unknown provider '${argument}'. Available: ${context.providers.join(', ')}`,
        };
      }
      return { kind: 'provider-select', provider };
    }

    case 'model': {
      if (!argument) {
        return context.model ? { kind: 'model-show' } : { kind: 'model-picker' };
      }
      return { kind: 'model-select', model: argument };
    }

    case 'models':
      return { kind: 'model-picker' };

    case 'session': {
      if (!argument) {
        return { kind: 'session-list' };
      }
      return { kind: 'session-select', session: argument };
    }

    case 'cd': {
      // The path is read from the raw command, not from the tokens: a path
      // that holds several spaces must keep them.
      const path = unquote(rawArgument(input, 'cd'));
      if (!path) {
        return {
          kind: 'error',
          message: 'Usage: /cd <path>. The path of the workspace of the tools.',
        };
      }
      return { kind: 'cd', path };
    }

    case 'config':
      return { kind: 'config' };

    default:
      return {
        kind: 'error',
        message: `Unknown command '/${parsed.name}'. Type /help for the command list.`,
      };
  }
}

/**
 * The argument of a command, as it was written.
 *
 * The command is split on the spaces to find the name of the command and
 * its arguments. A value that holds spaces must keep them: the raw text
 * that follows the name of the command is returned here.
 */
function rawArgument(input: string, name: string): string {
  const body = input.trim().slice(1);
  const match = /^(\S+)\s*([\s\S]*)$/.exec(body);
  if (!match || match[1]?.toLowerCase() !== name) {
    return '';
  }
  return (match[2] ?? '').trim();
}

/**
 * Remove the quotes around an argument.
 *
 * The quotes are a way to write a value that holds spaces: they are not
 * part of the value.
 */
function unquote(value: string): string {
  if (value.length < 2) {
    return value;
  }

  const first = value[0];
  const last = value[value.length - 1];
  if ((first === '"' || first === "'") && first === last) {
    return value.slice(1, -1);
  }

  return value;
}

/** Human readable rendering of the command list. */
export function formatCommandHelp(
  commands: readonly SlashCommandDefinition[] = SLASH_COMMANDS
): string {
  return commands.map((command) => `${command.usage.padEnd(22)} ${command.description}`).join('\n');
}
