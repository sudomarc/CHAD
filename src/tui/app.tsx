/**
 * CHAD terminal user interface.
 *
 * The Ink application is a thin shell around the agent runtime: it submits
 * user turns to `AgentLoop`, renders runtime events as they arrive and
 * mediates interactive permission requests.
 */

import { Box, Text, useApp, useInput } from 'ink';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Task } from '../domain/contracts.js';
import type { Message } from '../domain/contracts.js';
import { fetchProviderCatalog } from '../gateway/catalog.js';
import type { CatalogProviderName } from '../gateway/catalog.js';
import type { Provider } from '../gateway/contracts.js';
import type { CatalogModel, ProviderCatalog } from '../gateway/contracts.js';
import { FakeProvider, getProviderRegistry } from '../gateway/registry.js';
import { AgentLoop } from '../runtime/loop.js';
import type { PermissionRequest } from '../runtime/loop.js';
import { ConfiguredPermissionPolicy, createDefaultRules } from '../runtime/permissions/policy.js';
import { DEFAULT_SANDBOX_POLICY } from '../runtime/permissions/sandbox.js';
import { createDefaultToolRegistry } from '../runtime/tools/index.js';
import { type SlashAction, formatCommandHelp, resolveSlashCommand } from './commands.js';
import { Input } from './components/Input.js';
import { ModelSelector } from './components/ModelSelector.js';
import { PermissionPrompt } from './components/PermissionPrompt.js';
import { StatusBar } from './components/StatusBar.js';
import { Transcript } from './components/Transcript.js';
import { PermissionBroker } from './permission-broker.js';
import { RuntimeStateStore } from './runtime-state.js';

export interface TuiAppProps {
  readonly workspaceRoot: string;
  readonly providerName: string;
  readonly model?: string;
  /** Run the shell without a model runtime (echoes the input back). */
  readonly standalone?: boolean;
  readonly createProvider?: (name: string) => Provider;
  readonly fetchCatalog?: (provider: string) => Promise<ProviderCatalog>;
}

const FAKE_MODEL = 'fake-model';

export function TuiApp({
  workspaceRoot,
  providerName,
  model,
  standalone = false,
  createProvider,
  fetchCatalog,
}: TuiAppProps) {
  const { exit } = useApp();

  const stateRef = useRef(new RuntimeStateStore({ provider: providerName, model }));
  const brokerRef = useRef(new PermissionBroker());
  const conversationRef = useRef<Message[]>([]);
  const loopRef = useRef<AgentLoop | undefined>(undefined);

  const [snapshot, setSnapshot] = useState(() => stateRef.current.snapshot);
  const [provider, setProvider] = useState(providerName);
  const [currentModel, setCurrentModel] = useState(model);
  const [history, setHistory] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [pendingPermission, setPendingPermission] = useState<PermissionRequest | undefined>();
  const [catalogModels, setCatalogModels] = useState<readonly CatalogModel[] | undefined>();

  const registry = useMemo(
    () => createDefaultToolRegistry(workspaceRoot, DEFAULT_SANDBOX_POLICY),
    [workspaceRoot]
  );

  const refresh = useCallback(() => {
    setSnapshot({ ...stateRef.current.snapshot });
  }, []);

  const providers = useMemo(() => {
    try {
      return [...getProviderRegistry().list()];
    } catch {
      return ['fake'];
    }
  }, []);

  const resolveProvider = useCallback(
    (name: string): Provider => {
      if (createProvider) {
        return createProvider(name);
      }
      if (name === 'fake') {
        return new FakeProvider();
      }
      const apiKey = process.env[`${name.toUpperCase()}_API_KEY`];
      return getProviderRegistry().createFromConfig({ provider: name, apiKey });
    },
    [createProvider]
  );

  const loadCatalog = useCallback(
    async (name: string): Promise<ProviderCatalog | undefined> => {
      if (fetchCatalog) {
        return fetchCatalog(name);
      }
      try {
        return await fetchProviderCatalog(name as CatalogProviderName);
      } catch {
        return undefined;
      }
    },
    [fetchCatalog]
  );

  // The fake provider has a built-in model; real providers need one.
  const effectiveModel = currentModel ?? (provider === 'fake' ? FAKE_MODEL : undefined);

  // ==========================================================================
  // Turn execution
  // ==========================================================================

  const runTurn = useCallback(
    async (text: string) => {
      const store = stateRef.current;
      store.addUserMessage(text);
      refresh();

      if (standalone) {
        store.addSystemMessage(
          `Standalone mode: no model configured. Received ${text.length} characters.`
        );
        refresh();
        return;
      }

      if (!effectiveModel) {
        store.addError(
          `No model configured for provider '${provider}'. Use /model <id> or /models to pick one.`
        );
        refresh();
        return;
      }

      let runtimeProvider: Provider;
      try {
        runtimeProvider = resolveProvider(provider);
      } catch (error) {
        // The requested provider cannot be used: report it instead of
        // answering with the fake model, which would report work that was
        // never done.
        store.addError(
          `Could not initialise provider '${provider}': ${
            error instanceof Error ? error.message : String(error)
          }. Set ${provider.toUpperCase()}_API_KEY or choose another provider.`
        );
        refresh();
        return;
      }

      const task = new Task(`tui-${Date.now()}`, text);
      task.messages = [...conversationRef.current];

      const loop = new AgentLoop({
        task,
        provider: runtimeProvider,
        registry,
        model: effectiveModel,
        policy: new ConfiguredPermissionPolicy(createDefaultRules()),
        sandboxPolicy: DEFAULT_SANDBOX_POLICY,
        limits: {
          maxIterations: 10,
          maxRequests: 20,
          maxToolCalls: 40,
          maxWallClockSeconds: 600,
          maxOutputBytes: 1_000_000,
        },
        streaming: true,
        // The tools must work in the configured workspace, not in the
        // directory the terminal happens to be started from.
        workspaceRoot,
        permissionResolver: async (request) => {
          setPendingPermission(request);
          const resolution = await brokerRef.current.request(request);
          setPendingPermission(undefined);
          return resolution;
        },
        onEvent: {
          emit: async (event) => {
            store.applyEvent(event);
            refresh();
          },
        },
      });

      loopRef.current = loop;
      setBusy(true);

      try {
        await loop.run();
      } catch (error) {
        store.addError(error instanceof Error ? error.message : String(error));
      } finally {
        conversationRef.current = task.messages.filter((message) => message.role !== 'system');
        loopRef.current = undefined;
        setBusy(false);
        refresh();
      }
    },
    [effectiveModel, provider, refresh, registry, resolveProvider, standalone, workspaceRoot]
  );

  // ==========================================================================
  // Slash commands
  // ==========================================================================

  const handleAction = useCallback(
    async (action: SlashAction) => {
      const store = stateRef.current;

      switch (action.kind) {
        case 'help':
          store.addSystemMessage(formatCommandHelp());
          break;

        case 'status':
          store.addSystemMessage(
            `provider: ${provider} · model: ${effectiveModel ?? '(not set)'} · ` +
              `iterations: ${snapshot.budget.iterations.used}/${snapshot.budget.iterations.total} · ` +
              `requests: ${snapshot.budget.requests.used}/${snapshot.budget.requests.total} · ` +
              `tool calls: ${snapshot.budget.toolCalls.used}/${snapshot.budget.toolCalls.total}`
          );
          break;

        case 'clear':
          store.clear();
          conversationRef.current = [];
          break;

        case 'quit':
          exit();
          return;

        case 'provider-list':
          store.addSystemMessage(`providers: ${providers.join(', ')} (current: ${provider})`);
          break;

        case 'provider-select': {
          setProvider(action.provider);
          store.setProvider(action.provider);
          setCurrentModel(undefined);
          store.setModel(undefined);
          store.addSystemMessage(`Provider set to '${action.provider}'.`);
          const catalog = await loadCatalog(action.provider);
          if (catalog && catalog.models.length > 0) {
            setCatalogModels(catalog.models);
          } else {
            store.addSystemMessage(
              `No catalogue available for '${action.provider}'. Use /model <id> to set a model manually.`
            );
          }
          break;
        }

        case 'model-show':
          store.addSystemMessage(`model: ${effectiveModel ?? '(not set)'}`);
          break;

        case 'model-picker': {
          const catalog = await loadCatalog(provider);
          if (!catalog) {
            store.addError(`Could not load the model catalogue for '${provider}'.`);
            break;
          }
          if (catalog.models.length === 0) {
            store.addSystemMessage(catalog.warning ?? 'No models published for this provider.');
            break;
          }
          setCatalogModels(catalog.models);
          break;
        }

        case 'model-select':
          setCurrentModel(action.model);
          store.setModel(action.model);
          store.addSystemMessage(`Model set to '${action.model}'.`);
          break;

        case 'error':
          store.addError(action.message);
          break;
      }

      refresh();
    },
    [effectiveModel, exit, loadCatalog, provider, providers, refresh, snapshot.budget]
  );

  const handleSubmit = useCallback(
    (text: string) => {
      setHistory((previous) => [text, ...previous.filter((entry) => entry !== text)].slice(0, 100));

      const action = resolveSlashCommand(text, {
        provider,
        model: currentModel,
        providers,
      });

      if (action) {
        void handleAction(action);
        return;
      }

      void runTurn(text);
    },
    [currentModel, handleAction, provider, providers, runTurn]
  );

  // ==========================================================================
  // Global keys
  // ==========================================================================

  const modalOpen = pendingPermission !== undefined || catalogModels !== undefined;

  useInput(
    (_input, key) => {
      if (modalOpen) {
        return;
      }
      if (key.escape && busy) {
        loopRef.current?.cancel();
      }
    },
    { isActive: busy && !modalOpen }
  );

  // ==========================================================================
  // Render
  // ==========================================================================

  return (
    <Box flexDirection="column">
      <Box flexDirection="column" flexGrow={1}>
        <Transcript entries={snapshot.entries} />
      </Box>

      {pendingPermission ? (
        <PermissionPrompt
          request={pendingPermission}
          onDecision={(resolution) => {
            brokerRef.current.resolve(resolution);
            setPendingPermission(undefined);
          }}
        />
      ) : null}

      {catalogModels ? (
        <ModelSelector
          models={catalogModels}
          isFocused={!pendingPermission}
          onSelect={(selected) => {
            setCurrentModel(selected.id);
            stateRef.current.setModel(selected.id);
            stateRef.current.addSystemMessage(`Model set to '${selected.id}'.`);
            setCatalogModels(undefined);
            refresh();
          }}
          onCancel={() => {
            setCatalogModels(undefined);
          }}
        />
      ) : null}

      <StatusBar
        provider={provider}
        model={effectiveModel}
        activity={snapshot.activity}
        budget={snapshot.budget}
      />

      {snapshot.notice ? (
        <Box paddingX={1}>
          <Text color="yellow">{snapshot.notice}</Text>
        </Box>
      ) : null}

      <Input
        onSubmit={handleSubmit}
        disabled={busy || modalOpen}
        history={history}
        placeholder={
          effectiveModel
            ? 'Type a task and press Enter…'
            : 'Type a task and press Enter (no model selected yet — /models)'
        }
      />
    </Box>
  );
}
