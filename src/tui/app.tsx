/**
 * CHAD terminal user interface.
 *
 * The Ink application is a thin shell around the agent runtime: it submits
 * user turns to `AgentLoop`, renders runtime events as they arrive and
 * mediates interactive permission requests.
 */

import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, resolve as resolvePath } from 'node:path';
import { Box, Text, useApp, useInput } from 'ink';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  credentialsPath,
  hasApiKey,
  providerCredentialStatus,
  providerNeedsApiKey,
  resolveApiKey,
  writeCredential,
} from '../config/credentials.js';
import { saveProviderModel, saveProviderSelection } from '../config/writer.js';
import { Task } from '../domain/contracts.js';
import type { LoopLimits, Message, SessionId, TaskId, ToolResult } from '../domain/contracts.js';
import { DEFAULT_LOOP_LIMITS } from '../domain/contracts.js';
import { fetchProviderCatalog } from '../gateway/catalog.js';
import type { CatalogProviderName } from '../gateway/catalog.js';
import type { Provider } from '../gateway/contracts.js';
import type { CatalogModel, ProviderCatalog } from '../gateway/contracts.js';
import { FakeProvider, getProviderRegistry } from '../gateway/registry.js';
import { AgentLoop } from '../runtime/loop.js';
import type { PermissionRequest } from '../runtime/loop.js';
import { ConfiguredPermissionPolicy, createDefaultRules } from '../runtime/permissions/policy.js';
import { DEFAULT_SANDBOX_POLICY } from '../runtime/permissions/sandbox.js';
import { getSessionStore } from '../runtime/sessions/store.js';
import type { SessionStore } from '../runtime/sessions/store.js';
import { createDefaultToolRegistry } from '../runtime/tools/index.js';
import { type SlashAction, formatCommandHelp, resolveSlashCommand } from './commands.js';
import { ApiKeyPrompt } from './components/ApiKeyPrompt.js';
import { Input } from './components/Input.js';
import { ModelSelector } from './components/ModelSelector.js';
import { PermissionPrompt } from './components/PermissionPrompt.js';
import { type ProviderEntry, ProviderSelector } from './components/ProviderSelector.js';
import { type SessionListItem, SessionSelector } from './components/SessionSelector.js';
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
  /** Configuration file the provider and the model are written to. */
  readonly configPath?: string;
  /**
   * Build the provider of a turn.
   *
   * The factory can be asynchronous: the user can change the provider while
   * it is built, and the turn then belongs to the provider that was
   * selected when it started.
   */
  readonly createProvider?: (name: string) => Provider | Promise<Provider>;
  readonly fetchCatalog?: (provider: string) => Promise<ProviderCatalog>;
  /**
   * Limits of the agent loop.
   *
   * They come from the configuration file: the interface must apply the same
   * budgets as `chad run`, otherwise a limit that the user has configured
   * would only apply to one of the two entry points.
   */
  readonly limits?: LoopLimits;
  /**
   * Store of the recorded sessions.
   *
   * The store is opened on demand: a session that is never listed nor
   * resumed must not create a database file.
   */
  readonly openSessionStore?: () => SessionStore;
}

const FAKE_MODEL = 'fake-model';

export function TuiApp({
  workspaceRoot,
  providerName,
  model,
  standalone = false,
  configPath,
  createProvider,
  fetchCatalog,
  limits,
  openSessionStore,
}: TuiAppProps) {
  const { exit } = useApp();

  const stateRef = useRef(new RuntimeStateStore({ provider: providerName, model, limits }));
  const brokerRef = useRef(new PermissionBroker());
  const conversationRef = useRef<Message[]>([]);
  const loopRef = useRef<AgentLoop | undefined>(undefined);
  /** True while a turn owns the runtime: a second turn cannot start. */
  const turnInFlightRef = useRef(false);
  /** The configuration writes are chained: they must not overlap. */
  const configQueueRef = useRef<Promise<void>>(Promise.resolve());
  /** Incremented for every catalogue request: the last one wins. */
  const catalogRequestRef = useRef(0);
  /** Incremented for every provider selection: a turn belongs to one. */
  const selectionRef = useRef(0);
  /** The session the turns are recorded in; created when the first turn runs. */
  const sessionIdRef = useRef<SessionId | undefined>(undefined);
  /**
   * The outcome of every tool call of the conversation.
   *
   * The conversation is cumulative: the messages of the earlier turns are
   * part of the history of the next one. Their outcomes must be kept too,
   * otherwise a restored conversation would show the tool calls of the
   * earlier turns without their result.
   */
  const resultsRef = useRef<Map<string, ToolResult>>(new Map());
  /**
   * True while the workspace is being changed.
   *
   * The change waits for the filesystem: a task submitted in the meantime
   * would run in the previous workspace, and two changes could finish out
   * of order.
   */
  const changingWorkspaceRef = useRef(false);

  const [snapshot, setSnapshot] = useState(() => stateRef.current.snapshot);
  const [provider, setProvider] = useState(providerName);
  const [currentModel, setCurrentModel] = useState(model);
  const [history, setHistory] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [pendingPermission, setPendingPermission] = useState<PermissionRequest | undefined>();
  const [catalog, setCatalog] = useState<
    { provider: string; models: readonly CatalogModel[] } | undefined
  >();
  const [providerEntries, setProviderEntries] = useState<readonly ProviderEntry[] | undefined>();
  const [apiKeyProvider, setApiKeyProvider] = useState<string | undefined>();
  /** The workspace of the tools; `/cd` changes it. */
  const [activeWorkspaceRoot, setActiveWorkspaceRoot] = useState(workspaceRoot);
  /** The sessions, or the tasks of a session, that are proposed to the user. */
  const [sessionPicker, setSessionPicker] = useState<
    | {
        readonly kind: 'sessions' | 'tasks';
        readonly title: string;
        readonly items: readonly SessionListItem[];
      }
    | undefined
  >();
  /** True while the workspace of the tools is being changed. */
  const [changingWorkspace, setChangingWorkspace] = useState(false);
  /** Whether the changes of the file tools are shown in the transcript. */
  const [showDiffs, setShowDiffs] = useState(false);

  const registry = useMemo(
    () => createDefaultToolRegistry(activeWorkspaceRoot, DEFAULT_SANDBOX_POLICY),
    [activeWorkspaceRoot]
  );

  /** The store of the sessions, opened when it is first needed. */
  const getStore = useCallback((): SessionStore => {
    return openSessionStore ? openSessionStore() : getSessionStore();
  }, [openSessionStore]);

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
    async (name: string): Promise<Provider> => {
      if (createProvider) {
        return createProvider(name);
      }
      if (name === 'fake') {
        return new FakeProvider();
      }
      // The environment variable of the provider has the priority over the
      // key saved by the user.
      const apiKey = await resolveApiKey(name);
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
  // Sessions
  // ==========================================================================

  /**
   * Record a finished turn in the session store.
   *
   * The task, its messages and its tool results are written so the session
   * can be listed and resumed later. The messages and the results of the
   * task are cumulative: they hold the whole conversation, so a restored
   * task shows the outcome of every tool call. A storage failure is
   * reported but does not fail the turn: the agent work already happened.
   */
  const persistTurn = useCallback(
    (task: Task) => {
      const store = stateRef.current;
      try {
        const sessionStore = getStore();
        let sessionId = sessionIdRef.current;
        if (!sessionId) {
          sessionId = sessionStore.createSession();
          sessionIdRef.current = sessionId;
        }

        for (const result of task.results) {
          resultsRef.current.set(result.toolCallId, result);
        }

        sessionStore.saveTask(task, sessionId, provider, effectiveModel);
        for (const message of task.messages) {
          sessionStore.saveMessage(task.id, message);
        }
        for (const result of resultsRef.current.values()) {
          sessionStore.saveToolResult(task.id, result);
        }
      } catch (error) {
        store.addError(
          `Could not record the session: ${error instanceof Error ? error.message : String(error)}`
        );
        refresh();
      }
    },
    [effectiveModel, getStore, provider, refresh]
  );

  // ==========================================================================
  // Turn execution
  // ==========================================================================

  const runTurn = useCallback(
    async (text: string) => {
      const store = stateRef.current;

      // The turn is reserved before the first wait: a second turn cannot
      // start while this one reads the credential file or builds the
      // provider. Without the guard, two loops would share the same owner
      // slot and only one of them could be cancelled.
      if (turnInFlightRef.current) {
        store.addError('A turn is already running. Wait for it to finish.');
        refresh();
        return;
      }
      turnInFlightRef.current = true;

      // The provider can change while the turn is prepared: the turn then
      // belongs to the provider that was selected when it started.
      const selection = selectionRef.current;

      try {
        store.addUserMessage(text);
        refresh();

        if (changingWorkspaceRef.current) {
          // The workspace is being changed: the turn would run in the
          // previous one.
          store.addError('The workspace is being changed. Wait for it to finish.');
          refresh();
          return;
        }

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

        // A provider without a credential asks for its key instead of failing
        // the turn: the user can answer the prompt and send the task again.
        // A damaged credential file is reported: asking for a key would fail
        // at the saving step anyway.
        if (!createProvider && providerNeedsApiKey(provider)) {
          let available: boolean;
          try {
            available = await hasApiKey(provider);
          } catch (error) {
            store.failTurn(
              `The credential store cannot be read: ${
                error instanceof Error ? error.message : String(error)
              }`
            );
            refresh();
            return;
          }
          if (selection !== selectionRef.current) {
            // The provider changed while the credential was read: the prompt
            // of the old provider would be the wrong one.
            store.addError('The provider changed: the task was not started.');
            refresh();
            return;
          }
          if (!available) {
            store.addError(`No API key for provider '${provider}'. Enter it to run the task.`);
            setApiKeyProvider(provider);
            refresh();
            return;
          }
        }

        let runtimeProvider: Provider;
        try {
          runtimeProvider = await resolveProvider(provider);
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

        if (selection !== selectionRef.current) {
          // The provider changed while it was built: the turn belongs to
          // the provider that is current now.
          store.addError('The provider changed: the task was not started.');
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
          limits: limits ?? DEFAULT_LOOP_LIMITS,
          streaming: true,
          // The tools must work in the configured workspace, not in the
          // directory the terminal happens to be started from.
          workspaceRoot: activeWorkspaceRoot,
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
          // The runtime publishes a terminal event for every run, but an
          // error can escape before it does: the state is cleared here, so
          // the next turn does not reuse the interrupted entry.
          store.failTurn(error instanceof Error ? error.message : String(error));
        } finally {
          conversationRef.current = task.messages.filter((message) => message.role !== 'system');
          loopRef.current = undefined;
          setBusy(false);
          refresh();
          persistTurn(task);
        }
      } finally {
        turnInFlightRef.current = false;
      }
    },
    [
      activeWorkspaceRoot,
      createProvider,
      effectiveModel,
      limits,
      persistTurn,
      provider,
      refresh,
      registry,
      resolveProvider,
      standalone,
    ]
  );

  // ==========================================================================
  // Provider and credential
  // ==========================================================================

  /**
   * Open the list of the providers.
   *
   * The list shows whether a credential is already available, so the user
   * knows which provider needs a key before selecting it.
   */
  const openProviderSelector = useCallback(async () => {
    const status = await providerCredentialStatus(providers);
    setProviderEntries(
      providers.map((name) => ({
        name,
        credential: status[name.toLowerCase()] ?? 'none',
        current: name === provider,
      }))
    );
  }, [provider, providers]);

  /**
   * Remember the provider and the model in the configuration file.
   *
   * The writes are chained: a selection that starts while another one is
   * still running waits for it. Without the chain, a late model selection
   * could be deleted by the reset of a provider that was chosen before.
   *
   * A configuration file that cannot be written is reported: the selection
   * still applies to the running session.
   */
  const rememberSelection = useCallback(
    async (providerName: string, modelName?: string) => {
      if (!configPath) {
        return;
      }

      const write = async (): Promise<void> => {
        if (modelName) {
          await saveProviderModel({ configPath, provider: providerName, model: modelName });
        } else {
          // The provider and the removal of the model of the previous
          // provider are published by one replacement: a command that reads
          // the file between the two writes would send the model of the old
          // provider to the new one.
          await saveProviderSelection({ configPath, provider: providerName });
        }
      };

      const pending = configQueueRef.current.catch(() => undefined).then(() => write());
      // The queue itself never fails: the error is reported to the user.
      configQueueRef.current = pending.catch(() => undefined);

      try {
        await pending;
      } catch (error) {
        stateRef.current.addError(
          `Could not save the selection in ${configPath}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
        refresh();
      }
    },
    [configPath, refresh]
  );

  /** Show the catalogue of a provider, when it publishes one. */
  const openModelCatalog = useCallback(
    async (providerName: string) => {
      const store = stateRef.current;
      const request = ++catalogRequestRef.current;
      const catalog = await loadCatalog(providerName);

      // The provider can change while the catalogue is loading: an obsolete
      // answer is discarded instead of opening the list of another provider.
      if (request !== catalogRequestRef.current) {
        return;
      }

      // A turn owns the input: a dialog that opens now would take the
      // Escape key, which cancels the turn.
      if (turnInFlightRef.current) {
        store.addSystemMessage(
          `The catalogue of '${providerName}' arrived while a task was running. Use /models when it is done.`
        );
        refresh();
        return;
      }

      if (catalog && catalog.models.length > 0) {
        setCatalog({ provider: providerName, models: catalog.models });
        return;
      }

      store.addSystemMessage(
        `No catalogue available for '${providerName}'. Use /model <id> to set a model manually.`
      );
      refresh();
    },
    [loadCatalog, refresh]
  );

  /**
   * Select a provider.
   *
   * A provider that needs a credential and has none asks for the key before
   * the catalogue is loaded.
   */
  const selectProvider = useCallback(
    async (providerName: string) => {
      const store = stateRef.current;

      // The catalogue of the previous provider is obsolete from now on.
      catalogRequestRef.current += 1;

      // The turn that is prepared belongs to the provider that was selected
      // when it started: a change here cancels it.
      selectionRef.current += 1;

      setProvider(providerName);
      store.setProvider(providerName);
      setCurrentModel(undefined);
      store.setModel(undefined);
      store.addSystemMessage(`Provider set to '${providerName}'.`);
      refresh();

      await rememberSelection(providerName);

      // A damaged credential file is reported: the key cannot be saved
      // while the file cannot be read.
      let available = true;
      try {
        available = !providerNeedsApiKey(providerName) || (await hasApiKey(providerName));
      } catch (error) {
        store.addError(
          `The credential store cannot be read: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
        refresh();
        return;
      }

      if (!available) {
        setApiKeyProvider(providerName);
        refresh();
        return;
      }

      await openModelCatalog(providerName);
    },
    [openModelCatalog, refresh, rememberSelection]
  );

  /** Save the key of a provider and continue with its catalogue. */
  const saveApiKey = useCallback(
    async (providerName: string, apiKey: string) => {
      const store = stateRef.current;
      setApiKeyProvider(undefined);

      try {
        const path = await writeCredential(providerName, apiKey);
        store.addSystemMessage(`API key saved for '${providerName}' in ${path}.`);
      } catch (error) {
        store.addError(
          `Could not save the API key: ${error instanceof Error ? error.message : String(error)}`
        );
        refresh();
        return;
      }

      refresh();
      await openModelCatalog(providerName);
    },
    [openModelCatalog, refresh]
  );

  // ==========================================================================
  // Workspace, sessions and configuration
  // ==========================================================================

  /**
   * Change the workspace of the tools.
   *
   * The path is resolved against the current workspace when it is relative,
   * then it is canonicalised: a symbolic link is followed, so the tools are
   * bound to the directory the user actually chose. The path must be an
   * existing directory.
   *
   * The change waits for the filesystem. The input is closed during the
   * wait: a task submitted in the meantime would run in the previous
   * workspace, and two changes could finish out of order.
   */
  const changeWorkspace = useCallback(
    async (path: string) => {
      const store = stateRef.current;

      if (changingWorkspaceRef.current) {
        store.addError('The workspace is already being changed.');
        refresh();
        return;
      }
      changingWorkspaceRef.current = true;
      setChangingWorkspace(true);

      try {
        const candidate = isAbsolute(path)
          ? resolvePath(path)
          : resolvePath(activeWorkspaceRoot, path);

        let canonical: string;
        try {
          canonical = await realpath(candidate);
        } catch {
          store.addError(`Cannot use '${path}': the directory does not exist.`);
          refresh();
          return;
        }

        try {
          const info = await stat(canonical);
          if (!info.isDirectory()) {
            store.addError(`Cannot use '${path}': it is not a directory.`);
            refresh();
            return;
          }
        } catch {
          store.addError(`Cannot use '${path}': the directory cannot be read.`);
          refresh();
          return;
        }

        setActiveWorkspaceRoot(canonical);
        store.addSystemMessage(`Workspace set to ${canonical}.`);
        refresh();
      } finally {
        changingWorkspaceRef.current = false;
        setChangingWorkspace(false);
      }
    },
    [activeWorkspaceRoot, refresh]
  );

  /**
   * Show the effective configuration.
   *
   * The secrets are never shown: the interface only says whether a key is
   * available for the current provider.
   */
  const showConfiguration = useCallback(async () => {
    const store = stateRef.current;

    let keyAvailable = false;
    try {
      keyAvailable = providerNeedsApiKey(provider) ? await hasApiKey(provider) : true;
    } catch {
      keyAvailable = false;
    }

    const effective = limits ?? DEFAULT_LOOP_LIMITS;
    const lines = [
      `provider: ${provider}`,
      `model: ${effectiveModel ?? '(not set)'}`,
      `workspace: ${activeWorkspaceRoot}`,
      `config file: ${configPath ?? '(not written)'}`,
      `credential: ${keyAvailable ? 'a key is available' : 'no key'}`,
      `limits: ${effective.maxIterations} iterations · ${effective.maxRequests} requests · ` +
        `${effective.maxToolCalls} tool calls · ${effective.maxWallClockSeconds}s · ` +
        `${effective.maxOutputBytes} bytes`,
    ];

    try {
      lines.push(`sessions: ${getStore().path}`);
    } catch {
      lines.push('sessions: (the store is not available)');
    }

    store.addSystemMessage(lines.join('\n'));
    refresh();
  }, [activeWorkspaceRoot, configPath, effectiveModel, getStore, limits, provider, refresh]);

  /** Show the list of the recorded sessions. */
  const openSessionSelector = useCallback(() => {
    const store = stateRef.current;

    let sessions: ReturnType<SessionStore['listSessions']>;
    try {
      sessions = getStore().listSessions();
    } catch (error) {
      store.addError(
        `The sessions cannot be read: ${error instanceof Error ? error.message : String(error)}`
      );
      refresh();
      return;
    }

    const items: SessionListItem[] = sessions.map((session) => {
      let taskCount = 0;
      try {
        taskCount = getStore().listTasks(session.id).length;
      } catch {
        taskCount = 0;
      }
      return {
        id: session.id,
        label: session.id,
        detail: `${taskCount} task(s) · updated ${session.updatedAt.toISOString()}`,
      };
    });

    setSessionPicker({ kind: 'sessions', title: 'Select a session', items });
  }, [getStore, refresh]);

  /** Show the tasks of a session. */
  const openTaskSelector = useCallback(
    (sessionId: SessionId) => {
      const store = stateRef.current;

      let tasks: ReturnType<SessionStore['listTasks']>;
      try {
        const sessionStore = getStore();
        if (!sessionStore.getSession(sessionId)) {
          store.addError(`No session '${sessionId}' is recorded.`);
          refresh();
          return;
        }
        tasks = sessionStore.listTasks(sessionId);
      } catch (error) {
        store.addError(
          `The tasks cannot be read: ${error instanceof Error ? error.message : String(error)}`
        );
        refresh();
        return;
      }

      const items: SessionListItem[] = tasks.map((task) => ({
        id: task.id,
        label: task.description,
        detail: `${task.status}${task.resumedAt ? ' · resumed' : ''} · ${task.id}`,
      }));

      setSessionPicker({ kind: 'tasks', title: `Tasks of ${sessionId}`, items });
    },
    [getStore, refresh]
  );

  /**
   * Restore a recorded task.
   *
   * The conversation is shown in the transcript and becomes the history of
   * the next turn. The recorded tool calls are history: they are never
   * dispatched again.
   *
   * The task is marked as restored, and the session that owns it is looked
   * up, before the conversation is changed: a write that fails must not
   * leave the interface with a restored conversation that it does not
   * announce.
   */
  const resumeTask = useCallback(
    (taskId: TaskId) => {
      const store = stateRef.current;

      let task: Task | null;
      let owner: SessionId | undefined;
      try {
        const sessionStore = getStore();
        task = sessionStore.getTask(taskId);

        if (task) {
          // The turns that follow belong to the session that was restored.
          const sessions = sessionStore.listSessions();
          const found = sessions.find((session) =>
            sessionStore.listTasks(session.id).some((entry) => entry.id === taskId)
          );
          owner = found?.id;

          sessionStore.markTaskResumed(taskId);
        }
      } catch (error) {
        store.addError(
          `The session cannot be restored: ${error instanceof Error ? error.message : String(error)}`
        );
        refresh();
        return;
      }

      if (!task) {
        store.addError(`No task '${taskId}' is recorded.`);
        refresh();
        return;
      }

      store.clear();
      store.restoreConversation(task.messages, task.results);
      conversationRef.current = task.messages.filter((message) => message.role !== 'system');
      resultsRef.current = new Map(task.results.map((result) => [result.toolCallId, result]));
      sessionIdRef.current = owner;

      store.addSystemMessage(
        `Session restored: ${taskId} (${task.messages.length} message(s)). The recorded tool calls are not replayed.`
      );
      refresh();
    },
    [getStore, refresh]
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
          resultsRef.current.clear();
          break;

        case 'quit':
          exit();
          return;

        case 'provider-list':
          await openProviderSelector();
          break;

        case 'provider-select':
          await selectProvider(action.provider);
          break;

        case 'model-show':
          store.addSystemMessage(`model: ${effectiveModel ?? '(not set)'}`);
          break;

        case 'model-picker':
          // The same path as the catalogue of a provider: a late answer
          // cannot open the list while a turn owns the input.
          await openModelCatalog(provider);
          break;

        case 'model-select':
          setCurrentModel(action.model);
          store.setModel(action.model);
          store.addSystemMessage(`Model set to '${action.model}'.`);
          await rememberSelection(provider, action.model);
          break;

        case 'session-list':
          openSessionSelector();
          break;

        case 'session-select':
          // The identifier of a session is given directly: the tasks of the
          // session are shown, and one of them can then be restored.
          openTaskSelector(action.session as SessionId);
          break;

        case 'cd':
          await changeWorkspace(action.path);
          break;

        case 'config':
          await showConfiguration();
          break;

        case 'error':
          store.addError(action.message);
          break;
      }

      refresh();
    },
    [
      changeWorkspace,
      effectiveModel,
      exit,
      openModelCatalog,
      openProviderSelector,
      openSessionSelector,
      openTaskSelector,
      provider,
      refresh,
      rememberSelection,
      selectProvider,
      showConfiguration,
      snapshot.budget,
    ]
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

  const modalOpen =
    pendingPermission !== undefined ||
    catalog !== undefined ||
    providerEntries !== undefined ||
    apiKeyProvider !== undefined ||
    sessionPicker !== undefined;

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

  // Ctrl+D opens or closes the changes of the file tools. The input ignores
  // the control characters, so the shortcut does not type anything.
  useInput(
    (input, key) => {
      if (key.ctrl && input === 'd') {
        setShowDiffs((previous) => !previous);
      }
    },
    { isActive: !modalOpen }
  );

  // ==========================================================================
  // Render
  // ==========================================================================

  return (
    <Box flexDirection="column">
      <Box flexDirection="column" flexGrow={1}>
        <Transcript entries={snapshot.entries} showDiffs={showDiffs} />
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

      {sessionPicker ? (
        <SessionSelector
          title={sessionPicker.title}
          items={sessionPicker.items}
          isFocused={!pendingPermission}
          emptyMessage="Nothing recorded yet. Use 'chad run' to record a session."
          onSelect={(selected) => {
            // The first list shows the sessions, the second one the tasks of
            // the session that was chosen.
            if (sessionPicker.kind === 'sessions') {
              openTaskSelector(selected as SessionId);
              return;
            }
            setSessionPicker(undefined);
            resumeTask(selected as TaskId);
          }}
          onCancel={() => {
            setSessionPicker(undefined);
          }}
        />
      ) : null}

      {providerEntries ? (
        <ProviderSelector
          providers={providerEntries}
          isFocused={!pendingPermission && !apiKeyProvider}
          onSelect={(selected) => {
            setProviderEntries(undefined);
            void selectProvider(selected);
          }}
          onCancel={() => {
            setProviderEntries(undefined);
          }}
        />
      ) : null}

      {apiKeyProvider ? (
        <ApiKeyPrompt
          provider={apiKeyProvider}
          storagePath={credentialsPath()}
          isFocused={!pendingPermission}
          onSubmit={(apiKey) => {
            void saveApiKey(apiKeyProvider, apiKey);
          }}
          onCancel={() => {
            setApiKeyProvider(undefined);
            stateRef.current.addSystemMessage(
              `No API key given for '${apiKeyProvider}'. The provider cannot be used until one is set.`
            );
            refresh();
          }}
        />
      ) : null}

      {catalog ? (
        <ModelSelector
          models={catalog.models}
          isFocused={!pendingPermission && !apiKeyProvider}
          onSelect={(selected) => {
            // The catalogue belongs to a provider: a model of another
            // provider is refused instead of being saved with the current
            // one.
            if (catalog.provider !== provider) {
              stateRef.current.addError(
                `The catalogue of '${catalog.provider}' is obsolete: the current provider is '${provider}'.`
              );
              setCatalog(undefined);
              refresh();
              return;
            }
            setCurrentModel(selected.id);
            stateRef.current.setModel(selected.id);
            stateRef.current.addSystemMessage(`Model set to '${selected.id}'.`);
            setCatalog(undefined);
            refresh();
            void rememberSelection(provider, selected.id);
          }}
          onCancel={() => {
            setCatalog(undefined);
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
        disabled={busy || modalOpen || changingWorkspace}
        history={history}
        disabledMessage={
          modalOpen
            ? 'A dialog is open — answer it to continue.'
            : changingWorkspace
              ? 'The workspace is being changed…'
              : undefined
        }
        placeholder={
          effectiveModel
            ? 'Type a task and press Enter…'
            : 'Type a task and press Enter (no model selected yet — /models)'
        }
      />
    </Box>
  );
}
