/**
 * CHAD CLI entry point.
 */

import { Command } from 'commander';
import { loadConfig, resolveConfigPath } from '../config/index.js';
import { createDefaultToolRegistry } from '../runtime/tools/index.js';
import { DefaultDenyPolicy } from '../runtime/permissions/policy.js';
import { DEFAULT_SANDBOX_POLICY } from '../runtime/permissions/sandbox.js';
import { AgentLoop, DEFAULT_LOOP_LIMITS } from '../runtime/loop.js';
import { getProviderRegistry, FakeProvider } from '../gateway/registry.js';
import type { Provider, ModelName } from '../gateway/contracts.js';
import { getSessionStore } from '../runtime/sessions/store.js';
import { Task } from '../domain/contracts.js';
import { __version__ } from './version.js';

const program = new Command();

program
  .name('chad')
  .description('CHAD — local-first general-purpose coding agent')
  .version(__version__)
  .option('--workspace <path>', 'Workspace directory (defaults to current directory)', process.cwd())
  .option('--config <path>', 'Explicit path to chad.toml configuration file')
  .option('-v, --verbose', 'Debug-level logging')
  .helpOption('-h, --help', 'Display help for command');

program
  .command('run')
  .description('Execute an agent task using the bounded agent runtime')
  .argument('<task>', 'Task description for the agent')
  .option('--provider <provider>', 'Model provider (overrides config)')
  .option('--model <model>', 'Model identifier (overrides config)')
  .option('--max-iterations <n>', 'Maximum iterations', String(DEFAULT_LOOP_LIMITS.maxIterations))
  .option('--max-requests <n>', 'Maximum model requests', String(DEFAULT_LOOP_LIMITS.maxRequests))
  .option('--max-tool-calls <n>', 'Maximum tool calls', String(DEFAULT_LOOP_LIMITS.maxToolCalls))
  .action(async (task: string, options) => {
    try {
      await runTask(task, options);
    } catch (error) {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  });

program
  .command('tui')
  .description('Launch the terminal user interface')
  .option('--standalone', 'Run shell without runtime (for testing)')
  .action(async () => {
    try {
      await runTui();
    } catch (error) {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  });

// Config command with subcommands
const configCmd = program
  .command('config')
  .description('Manage configuration');

configCmd
  .command('get <key>')
  .description('Get a configuration value')
  .action(async (key) => {
    await configGet(key);
  });

configCmd
  .command('set <key> <value>')
  .description('Set a configuration value')
  .action(async (key, value) => {
    await configSet(key, value);
  });

configCmd
  .command('path')
  .description('Show the configuration file path')
  .action(async () => {
    await configPath();
  });

// Provider command with subcommands
const providerCmd = program
  .command('provider')
  .description('Manage model providers');

providerCmd
  .command('list')
  .description('List available providers')
  .action(async () => {
    await providerList();
  });

providerCmd
  .command('select <provider>')
  .description('Select a provider and fetch model catalog')
  .action(async (provider) => {
    await providerSelect(provider);
  });

providerCmd
  .command('use <model>')
  .description('Save a model from the current catalog')
  .action(async (model) => {
    await providerUse(model);
  });

// Session command with subcommands
const sessionCmd = program
  .command('session')
  .description('Manage sessions');

sessionCmd
  .command('list')
  .description('List sessions')
  .action(async () => {
    await sessionList();
  });

sessionCmd
  .command('resume <id>')
  .description('Resume a session')
  .action(async (id) => {
    await sessionResume(id);
  });

sessionCmd
  .command('delete <id>')
  .description('Delete a session')
  .action(async (id) => {
    await sessionDelete(id);
  });

program.parseAsync(process.argv).catch(() => {});

// ============================================================================
// Command Implementations
// ============================================================================

interface RunCommandOptions {
  workspace: string;
  config?: string;
  provider?: string;
  model?: string;
  maxIterations: string;
  maxRequests: string;
  maxToolCalls: string;
}

async function runTask(taskDescription: string, options: RunCommandOptions): Promise<void> {
  const config = await loadConfig({
    workspaceRoot: options.workspace,
    configPath: options.config,
  });

  // Build tool registry
  const registry = createDefaultToolRegistry(config.workspaceRoot, DEFAULT_SANDBOX_POLICY);

  // Build provider
  const providerName = options.provider ?? config.provider ?? 'fake';
  let provider: Provider;
  if (providerName === 'fake') {
    provider = new FakeProvider();
  } else {
    const registry = getProviderRegistry();
    provider = registry.createFromConfig({ provider: providerName, apiKey: process.env[`${providerName.toUpperCase()}_API_KEY`] });
  }

  // Build limits
  const limits = {
    maxIterations: Number.parseInt(options.maxIterations, 10),
    maxRequests: Number.parseInt(options.maxRequests, 10),
    maxToolCalls: Number.parseInt(options.maxToolCalls, 10),
    maxWallClockSeconds: DEFAULT_LOOP_LIMITS.maxWallClockSeconds,
    maxOutputBytes: DEFAULT_LOOP_LIMITS.maxOutputBytes,
  };

  // Create task
  const task = new Task(`task-${Date.now()}`, taskDescription);

  // Create and run loop
  const loop = new AgentLoop({
    task,
    provider,
    registry,
    model: (options.model ?? config.model) as ModelName,
    policy: new DefaultDenyPolicy(),
    sandboxPolicy: DEFAULT_SANDBOX_POLICY,
    limits,
  });

  const report = await loop.run();

  // Print report
  console.log(`CHAD task ${report.taskId}`);
  console.log(`  status:      ${report.status}`);
  console.log(`  outcome:     ${report.outcome}`);
  console.log(`  iterations:  ${report.iterations}`);
  console.log(`  requests:    ${report.requests}`);
  console.log(`  tool calls:  ${report.toolCalls}`);
  console.log(`  wall clock:  ${report.wallClockSeconds.toFixed(2)}s`);

  if (report.error) {
    console.log(`  error:       ${report.error}`);
  }

  if (report.actions.length > 0) {
    console.log('  actions:');
    for (const action of report.actions) {
      console.log(`    - ${action.kind} ${action.target}: ${action.ok ? 'ok' : 'failed'} ${action.detail ? `(${action.detail})` : ''}`);
    }
  }

  if (report.results.length > 0) {
    console.log('  results:');
    for (const result of report.results) {
      console.log(`    - ${result.name}: ${result.error ? 'error' : 'ok'}`);
      if (result.error) console.log(`        ${result.error}`);
      else if (result.output) console.log(`        ${result.output.slice(0, 200)}${result.output.length > 200 ? '...' : ''}`);
    }
  }

  // Exit code based on outcome
  if (report.outcome === 'completed') process.exit(0);
  if (report.outcome === 'waiting_for_permission') process.exit(1);
  process.exit(2);
}

async function runTui(): Promise<void> {
  console.log('TUI not yet implemented. Use `chad run` for now.');
  process.exit(0);
}

async function configGet(key: string): Promise<void> {
  const config = await loadConfig({});
  const value = Object.hasOwn(config, key) ? config[key as keyof typeof config] : undefined;
  if (value === undefined) {
    console.log(`Config key '${key}' not set`);
    process.exit(1);
  }
  console.log(value);
}

async function configSet(key: string, value: string): Promise<void> {
  const configPath = resolveConfigPath({});
  console.log(`Setting ${key}=${value} in ${configPath}`);
  // TODO: Implement
}

async function configPath(): Promise<void> {
  const path = resolveConfigPath({});
  console.log(path);
}

async function providerList(): Promise<void> {
  const registry = getProviderRegistry();
  console.log('Available providers:');
  for (const name of registry.list()) {
    console.log(`  ${name}`);
  }
}

async function providerSelect(provider: string): Promise<void> {
  console.log(`Fetching catalog for ${provider}...`);
  // TODO: Implement catalog fetch
  console.log('Not yet implemented');
}

async function providerUse(model: string): Promise<void> {
  console.log(`Saving model ${model}...`);
  // TODO: Implement
}

async function sessionList(): Promise<void> {
  const store = getSessionStore();
  const sessions = store.listSessions();
  if (sessions.length === 0) {
    console.log('No sessions');
    return;
  }
  console.log('Sessions:');
  for (const s of sessions) {
    console.log(`  ${s.id}  created: ${s.createdAt.toISOString()}  updated: ${s.updatedAt.toISOString()}`);
  }
}

async function sessionResume(id: string): Promise<void> {
  console.log(`Resuming session ${id}...`);
  // TODO: Implement
}

async function sessionDelete(id: string): Promise<void> {
  console.log(`Deleting session ${id}...`);
  // TODO: Implement
}