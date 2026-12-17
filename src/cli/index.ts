/**
 * CHAD CLI entry point.
 */

import { Command } from 'commander';
import { resolveApiKey } from '../config/credentials.js';
import { loadConfig, resolveConfigPath } from '../config/index.js';
import { resolveLimits } from '../config/limits.js';
import { ConfigSchema } from '../config/schema.js';
import {
  readConfigFile,
  removeConfigValue,
  saveProviderModel,
  writeConfigValue,
} from '../config/writer.js';
import { Task } from '../domain/contracts.js';
import type { SessionId } from '../domain/contracts.js';
import { SUPPORTED_CATALOG_PROVIDERS, fetchProviderCatalog } from '../gateway/catalog.js';
import type { CatalogProviderName } from '../gateway/catalog.js';
import type { Provider } from '../gateway/contracts.js';
import { FakeProvider, getProviderRegistry } from '../gateway/registry.js';
import { AgentLoop } from '../runtime/loop.js';
import { ReadOnlyPolicy } from '../runtime/permissions/policy.js';
import { DEFAULT_SANDBOX_POLICY } from '../runtime/permissions/sandbox.js';
import { getSessionStore } from '../runtime/sessions/store.js';
import { createDefaultToolRegistry } from '../runtime/tools/index.js';
import { __version__ } from './version.js';

// ============================================================================
// Command option types
// ============================================================================

interface GlobalOptions {
  workspace?: string;
  config?: string;
  verbose?: boolean;
}

interface RunOptions extends GlobalOptions {
  provider?: string;
  model?: string;
  maxIterations?: string;
  maxRequests?: string;
  maxToolCalls?: string;
}

interface TuiOptions extends GlobalOptions {
  provider?: string;
  model?: string;
  standalone?: boolean;
}

/**
 * Build a provider from its name.
 *
 * The API key is read from the environment first, then from the credential
 * file of the user. It is never read from the configuration file or from the
 * command line, and it is never printed.
 */
async function createProvider(providerName: string): Promise<Provider> {
  if (providerName === 'fake') {
    return new FakeProvider();
  }

  const apiKey = await resolveApiKey(providerName);
  return getProviderRegistry().createFromConfig({ provider: providerName, apiKey });
}

/** Render the FREE / PAID / UNKNOWN price classification. */
function priceLabel(status: 'free' | 'paid' | 'unknown'): string {
  switch (status) {
    case 'free':
      return 'FREE';
    case 'paid':
      return 'PAID';
    default:
      return 'UNKNOWN';
  }
}

/** Render whether a model is known to support tool calls. */
function describeToolSupport(toolCall: boolean | null): string {
  if (toolCall === true) return 'yes';
  if (toolCall === false) return 'no';
  return 'unknown';
}

const program = new Command();

program
  .name('chad')
  .description('CHAD — local-first general-purpose coding agent')
  .version(__version__)
  .option(
    '--workspace <path>',
    'Workspace directory (defaults to current directory)',
    process.cwd()
  )
  .option('--config <path>', 'Explicit path to chad.toml configuration file')
  .option('-v, --verbose', 'Debug-level logging')
  .helpOption('-h, --help', 'Display help for command');

program
  .command('run')
  .description('Execute an agent task using the bounded agent runtime')
  .argument('<task>', 'Task description for the agent')
  .option('--provider <provider>', 'Model provider (overrides config)')
  .option('--model <model>', 'Model identifier (overrides config)')
  .option('--max-iterations <n>', 'Maximum iterations (overrides config)')
  .option('--max-requests <n>', 'Maximum model requests (overrides config)')
  .option('--max-tool-calls <n>', 'Maximum tool calls (overrides config)')
  .action(async (task: string, options) => {
    try {
      await runTask(task, { ...program.opts(), ...options });
    } catch (error) {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  });

program
  .command('tui')
  .description('Launch the terminal user interface')
  .option('--provider <provider>', 'Model provider (overrides config)')
  .option('--model <model>', 'Model identifier (overrides config)')
  .option('--standalone', 'Run shell without runtime (for testing)')
  .action(async (options) => {
    try {
      await runTui({ ...program.opts(), ...options });
    } catch (error) {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  });

// Config command with subcommands
const configCmd = program.command('config').description('Manage configuration');

configCmd
  .command('get <key>')
  .description('Get a configuration value')
  .action(async (key) => {
    await configGet(key, program.opts());
  });

configCmd
  .command('set <key> <value>')
  .description('Set a configuration value')
  .action(async (key, value) => {
    await configSet(key, value, program.opts());
  });

configCmd
  .command('path')
  .description('Show the configuration file path')
  .action(async () => {
    await configPath(program.opts());
  });

// Provider command with subcommands
const providerCmd = program.command('provider').description('Manage model providers');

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
    await providerSelect(provider, program.opts());
  });

providerCmd
  .command('use <model>')
  .description('Save a model from the current catalog')
  .action(async (model) => {
    await providerUse(model, program.opts());
  });

// Session command with subcommands
const sessionCmd = program.command('session').description('Manage sessions');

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
  .description('Delete a session and its tasks')
  .option('--yes', 'Confirm the deletion')
  .action(async (id, options) => {
    await sessionDelete(id, options?.yes === true);
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  // A rejected command must not disappear silently: report it and fail.
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

// ============================================================================
// Command Implementations
// ============================================================================

/**
 * Run a task from the command line.
 */
async function runTask(taskDescription: string, options: RunOptions): Promise<void> {
  const config = await loadConfig({
    workspaceRoot: options.workspace,
    configPath: options.config,
  });

  // Build tool registry
  const registry = createDefaultToolRegistry(config.workspaceRoot, DEFAULT_SANDBOX_POLICY);

  // Build provider
  const providerName = options.provider ?? config.provider ?? 'fake';
  const model = options.model ?? config.model;
  if (!model && providerName !== 'fake') {
    console.error(
      `Error: no model configured for provider '${providerName}'. Set it with \`chad config set model <id>\` or pass --model.`
    );
    process.exit(2);
  }

  let provider: Provider;
  try {
    provider = await createProvider(providerName);
  } catch (error) {
    // A provider that cannot be initialised is a setup error, not a reason to
    // answer the task with a fake model: the run would report work that was
    // never done.
    console.error(
      `Error: could not initialise the ${providerName} provider: ` +
        `${error instanceof Error ? error.message : String(error)}`
    );
    console.error(
      `Set the API key for ${providerName.toUpperCase()}, choose another provider, or use --provider fake to run against the built-in fake model.`
    );
    process.exit(2);
  }

  // Build limits. A value given on the command line wins over the value in
  // the configuration file, which wins over the built-in default.
  const limits = resolveLimits(options, config);

  // Create task
  const task = new Task(`task-${Date.now()}`, taskDescription);

  // Create and run loop. The non-interactive CLI grants read-only tools only:
  // write, shell and git-mutating tools stay denied, matching the Python CLI.
  const loop = new AgentLoop({
    task,
    provider,
    registry,
    model: model ?? 'fake-model',
    policy: new ReadOnlyPolicy(),
    sandboxPolicy: DEFAULT_SANDBOX_POLICY,
    limits,
    workspaceRoot: config.workspaceRoot,
  });

  const report = await loop.run();

  // Persist the run so the session can be inspected or resumed later.
  const sessionId = persistRun(task, providerName, model);

  // Print report
  console.log(`CHAD task ${report.taskId}`);
  console.log(`  session:     ${sessionId}`);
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
      console.log(
        `    - ${action.kind} ${action.target}: ${action.ok ? 'ok' : 'failed'} ${action.detail ? `(${action.detail})` : ''}`
      );
    }
  }

  if (report.results.length > 0) {
    console.log('  results:');
    for (const result of report.results) {
      console.log(`    - ${result.name}: ${result.error ? 'error' : 'ok'}`);
      if (result.error) console.log(`        ${result.error}`);
      else if (result.output)
        console.log(
          `        ${result.output.slice(0, 200)}${result.output.length > 200 ? '...' : ''}`
        );
    }
  }

  // What the run did, and what it did not verify. The fields are empty
  // when nothing fills them: the report never invents a file or a check.
  if (report.filesChanged.length > 0) {
    console.log('  files changed:');
    for (const file of report.filesChanged) {
      console.log(`    - ${file}`);
    }
  }

  if (report.checksRun.length > 0) {
    console.log('  checks run:');
    for (const check of report.checksRun) {
      console.log(`    - ${check}`);
    }
  }

  if (report.unverified.length > 0) {
    console.log('  unverified:');
    for (const note of report.unverified) {
      console.log(`    - ${note}`);
    }
  }

  // Exit code based on outcome
  if (report.outcome === 'completed') process.exit(0);
  if (report.outcome === 'waiting_for_permission') process.exit(1);
  process.exit(2);
}

/**
 * Store a finished run in a new session.
 *
 * The task, its messages and its tool results are written so the session can
 * be listed and restored later. A storage failure is reported but does not
 * fail the run: the agent work already happened.
 */
function persistRun(task: Task, provider: string, model?: string): SessionId {
  try {
    // Opening the store can fail (an unwritable directory, a file where the
    // directory should be), so it is part of the guarded section.
    const store = getSessionStore();
    const sessionId = store.createSession();
    store.saveTask(task, sessionId, provider, model);

    for (const message of task.messages) {
      store.saveMessage(task.id, message);
    }
    for (const result of task.results) {
      store.saveToolResult(task.id, result);
    }

    return sessionId;
  } catch (error) {
    console.error(
      `warning: could not persist the session: ${error instanceof Error ? error.message : String(error)}`
    );
    return 'not-saved' as SessionId;
  }
}

async function runTui(options: TuiOptions): Promise<void> {
  const config = await loadConfig({
    workspaceRoot: options.workspace,
    configPath: options.config,
  });

  const { renderTui } = await import('../tui/index.js');

  // The provider and the model chosen in the interface are written to the
  // configuration file of the project, so the next run starts with them.
  const configPath =
    config.explicitConfigPath ??
    (await resolveConfigPath({
      workspaceRoot: config.workspaceRoot,
      configPath: options.config,
    }));

  await renderTui({
    workspaceRoot: config.workspaceRoot,
    providerName: options.provider ?? config.provider ?? 'fake',
    model: options.model ?? config.model,
    standalone: options.standalone === true,
    configPath,
    // The interface applies the same budgets as `chad run`: a limit that the
    // user has configured must not apply to one entry point only.
    limits: resolveLimits({}, config),
    // The same store as `chad run`: the interface lists the sessions that the
    // command line recorded, and records its own turns there.
    openSessionStore: () => getSessionStore(),
  });
}

async function configGet(key: string, options: GlobalOptions): Promise<void> {
  const config = await loadConfig({
    workspaceRoot: options.workspace,
    configPath: options.config,
  });
  const value = (config as unknown as Record<string, unknown>)[key];
  if (value === undefined) {
    console.log(`Config key '${key}' not set`);
    process.exit(1);
  }
  console.log(value);
}

async function configSet(key: string, value: string, options: GlobalOptions): Promise<void> {
  const configPath = await resolveConfigPath({
    workspaceRoot: options.workspace,
    configPath: options.config,
  });
  const existing = await readExistingProviderModel(configPath);

  // `provider` and `model` are written together by the atomic config writer
  // whenever both are known, so the file never ends up with a provider that
  // has lost its model. When only one of them is known the single key is
  // written, preserving every other setting.
  if (key === 'provider' || key === 'model') {
    const provider = key === 'provider' ? value : existing.provider;
    const model = key === 'model' ? value : existing.model;

    if (provider && model) {
      const written = await saveProviderModel({ configPath, provider, model });
      console.log(`Set ${key}=${value} in ${written}`);
      return;
    }
  }

  const parsed = ConfigSchema.shape[key as keyof typeof ConfigSchema.shape];
  if (!parsed) {
    console.error(`Error: unknown config key '${key}'`);
    process.exit(2);
  }

  const coerced = coerceConfigValue(parsed, value);
  if (!coerced.ok) {
    console.error(`Error: invalid value for '${key}': ${coerced.error}`);
    process.exit(2);
  }

  await writeConfigValue(configPath, key, coerced.value);
  console.log(`Set ${key}=${value} in ${configPath}`);
}

/**
 * Read the provider and model already stored in a config file.
 *
 * A missing file is not an error here: the file is created by the write.
 */
async function readExistingProviderModel(
  configPath: string
): Promise<{ provider?: string; model?: string }> {
  const config = await readConfigFile(configPath);
  return { provider: config?.provider, model: config?.model };
}

/**
 * Coerce a command-line string into the type the config schema expects.
 *
 * The schema is the source of truth: a value is accepted only when it
 * satisfies the schema once coerced, so an invalid setting is reported
 * instead of being written to `chad.toml`.
 */
function coerceConfigValue(
  schema: {
    safeParse: (value: unknown) => {
      success: boolean;
      data?: unknown;
      error?: { issues: Array<{ message: string }> };
    };
  },
  raw: string
): { ok: true; value: string | number | boolean } | { ok: false; error: string } {
  const candidates: unknown[] = [raw];

  // Numeric and boolean settings arrive as strings on the command line.
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) {
    candidates.push(Number(raw));
  }
  if (raw === 'true' || raw === 'false') {
    candidates.push(raw === 'true');
  }

  for (const candidate of candidates) {
    const result = schema.safeParse(candidate);
    if (result.success) {
      const data = result.data;
      if (typeof data === 'string' || typeof data === 'number' || typeof data === 'boolean') {
        return { ok: true, value: data };
      }
      return { ok: false, error: 'value must be a string, number or boolean' };
    }
  }

  const last = schema.safeParse(raw);
  return {
    ok: false,
    error: last.error?.issues[0]?.message ?? 'invalid value',
  };
}

async function configPath(options: GlobalOptions): Promise<void> {
  const path = await resolveConfigPath({
    workspaceRoot: options.workspace,
    configPath: options.config,
  });
  console.log(path);
}

async function providerList(): Promise<void> {
  const registry = getProviderRegistry();
  console.log('Available providers:');
  for (const name of registry.list()) {
    console.log(`  ${name}`);
  }
}

async function providerSelect(provider: string, options: GlobalOptions): Promise<void> {
  const name = provider.toLowerCase();

  if (name === 'fake') {
    console.error(
      'Error: the fake provider has a built-in model and no catalogue. Use `chad config set provider fake` to use it.'
    );
    process.exit(2);
  }

  if (!SUPPORTED_CATALOG_PROVIDERS[name as CatalogProviderName]) {
    console.error(
      `Error: unknown provider '${provider}'. Available: ${getProviderRegistry().list().join(', ')}`
    );
    process.exit(2);
  }

  console.log(`Fetching catalog for ${name}...`);
  const catalog = await fetchProviderCatalog(name as CatalogProviderName);
  console.log(`${catalog.providerName}: ${catalog.models.length} models`);

  if (catalog.warning) {
    console.log(`  warning: ${catalog.warning}`);
  }

  for (const model of catalog.models.slice(0, 20)) {
    console.log(
      `  ${model.id}  ${priceLabel(model.priceStatus)}  tools=${describeToolSupport(model.toolCall)}`
    );
  }
  if (catalog.models.length > 20) {
    console.log(`  ... and ${catalog.models.length - 20} more`);
  }

  // Remember the provider so `chad provider use <model>` saves a matching
  // provider/model pair instead of pairing the model with a stale provider.
  const configPath = await resolveConfigPath({
    workspaceRoot: options.workspace,
    configPath: options.config,
  });
  await writeConfigValue(configPath, 'provider', name);
  // The model of the previous provider does not belong to the new one.
  await removeConfigValue(configPath, 'model');
  console.log(`\nSelected provider '${name}'. Save a model with: chad provider use <model-id>`);
}

async function providerUse(model: string, options: GlobalOptions): Promise<void> {
  const configPath = await resolveConfigPath({
    workspaceRoot: options.workspace,
    configPath: options.config,
  });
  const existing = await readExistingProviderModel(configPath);
  const provider = existing.provider;

  if (!provider || provider === 'fake') {
    console.error(
      'Error: no provider selected. Run `chad provider select <provider>` before choosing a model.'
    );
    process.exit(2);
  }

  if (!SUPPORTED_CATALOG_PROVIDERS[provider as CatalogProviderName]) {
    console.error(`Error: provider '${provider}' has no model catalogue.`);
    process.exit(2);
  }

  // Validate the model against the live catalogue so a typo or a model from
  // another provider is rejected instead of being written to the config.
  const catalog = await fetchProviderCatalog(provider as CatalogProviderName);
  const selected = catalog.models.find((item) => item.id === model);

  if (!selected) {
    console.error(`Error: model '${model}' is not in the ${catalog.providerName} catalogue.`);
    process.exit(2);
  }

  if (selected.toolCall === false) {
    console.error(
      `Error: model '${selected.id}' is marked as not supporting tool calls. CHAD's coding runtime needs tools, so it was not selected.`
    );
    process.exit(2);
  }

  const saved = await saveProviderModel({ configPath, provider, model: selected.id });
  console.log(`Saved ${provider} / ${selected.id} to ${saved}.`);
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
    const tasks = store.listTasks(s.id);
    console.log(
      `  ${s.id}  created: ${s.createdAt.toISOString()}  updated: ${s.updatedAt.toISOString()}  tasks: ${tasks.length}`
    );
    for (const task of tasks) {
      console.log(`    - ${task.id}  ${task.status}  ${task.description}`);
    }
  }
}

/**
 * Show the restored state of a session.
 *
 * The task, its messages and its tool results are read back from the store
 * exactly as they were recorded, so the conversation can be inspected before
 * it is continued.
 */
async function sessionResume(id: string): Promise<void> {
  const store = getSessionStore();
  const sessionId = id as SessionId;
  const session = store.getSession(sessionId);

  if (!session) {
    console.error(`Error: no session '${id}'. Run \`chad session list\` to see the sessions.`);
    process.exit(1);
  }

  const tasks = store.listTasks(sessionId);
  console.log(`Session ${session.id}`);
  console.log(`  created: ${session.createdAt.toISOString()}`);
  console.log(`  updated: ${session.updatedAt.toISOString()}`);
  console.log(`  tasks:   ${tasks.length}`);

  for (const task of tasks) {
    console.log(`\nTask ${task.id}  [${task.status}]`);
    console.log(`  ${task.description}`);
    if (task.provider) {
      console.log(`  provider: ${task.provider}${task.model ? ` · model: ${task.model}` : ''}`);
    }
  }

  const latest = store.getLatestTask(sessionId);
  if (!latest) {
    console.log('\nNo task recorded for this session.');
    return;
  }

  console.log(`\nConversation of ${latest.id}:`);
  for (const message of latest.messages) {
    const label = message.role.padEnd(9);
    const text = message.content.replace(/\s+$/, '') || '(empty)';
    console.log(`  ${label} ${text}`);
  }

  if (latest.results.length > 0) {
    console.log('\nTool results:');
    for (const result of latest.results) {
      console.log(`  ${result.name}: ${result.error ? `error (${result.error})` : 'ok'}`);
    }
  }
}

/**
 * Delete a session and everything recorded under it.
 *
 * The deletion is irreversible, so it only runs when the caller confirms it
 * with `--yes`.
 */
async function sessionDelete(id: string, confirmed: boolean): Promise<void> {
  const store = getSessionStore();
  const sessionId = id as SessionId;
  const session = store.getSession(sessionId);

  if (!session) {
    console.error(`Error: no session '${id}'.`);
    process.exit(1);
  }

  const tasks = store.listTasks(sessionId);

  if (!confirmed) {
    console.log(`Session ${session.id} holds ${tasks.length} task(s):`);
    for (const task of tasks) {
      console.log(`  - ${task.id}  ${task.description}`);
    }
    console.log('\nThis cannot be undone. Re-run with --yes to delete the session.');
    process.exit(2);
  }

  const deleted = store.deleteSession(sessionId);
  if (!deleted) {
    console.error(`Error: session '${id}' could not be deleted.`);
    process.exit(1);
  }

  console.log(`Deleted session ${session.id} (${tasks.length} task(s)).`);
}
