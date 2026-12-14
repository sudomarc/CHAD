# CHAD TypeScript Migration — Execution Plan

> **Goal:** Full functional parity + TypeScript architecture in ~12-16 weeks
> **Principle:** Vertical slices — each phase delivers working end-to-end capability

## Status

The checkboxes below are the plan as it was written. The operational source of
truth is the set of GitHub issues and pull requests, not this file.

| Phase | State |
|---|---|
| Phase 0 — Audit & characterization | Done |
| Phase 1 — Foundation TypeScript | Done (PR #96) |
| Phase 2 — Gateway & providers | Done (PR #97) |
| Phase 3 — Runtime & tools | Done (PR #101) |
| Phase 4 — CLI & TUI | Done (PR #101, PR #108); the diff view is in progress (#99) |
| Phase 5 — Context, memory, persistence | In progress; the session commands are in PR #108 (#100) |
| Phase 6 — Packaging & distribution | Done for Debian and APT |
| Phase 7 — Python removal & cleanup | Not started |

The TypeScript implementation is the application. The Python tree in
`src/chad/` remains only as compatibility material until the parity cleanup is
completed.

---

## Phase 0: Audit & Characterization (Week 1) ✅ *In Progress*

### Done
- [x] Repository inspection (Git status, branches, commits)
- [x] Architecture documentation review (AGENTS.md, CLAUDE.md, ADRs, docs/)
- [x] Python codebase mapping (all modules, contracts, tests)
- [x] Test suite execution (113 tests passing)
- [x] Claude Code clean-room analysis (docs/claude-code-analysis.md)
- [x] Comparison table (docs/comparison-table.md)
- [x] ADR-0004 written (docs/adr/0004-typescript-migration.md)

### Remaining
- [ ] Characterize critical paths as executable specs (JSON fixtures for loop, providers, tools)
- [ ] Document Python runtime behavior for parity validation
- [ ] Create GitHub issues for each migration phase

---

## Phase 1: Foundation TypeScript (Weeks 1-2)

### Setup
- [ ] `bun init` in `/home/marco/Projects/CHAD` (or new worktree)
- [ ] `tsconfig.json` — strict mode, ES2022, NodeNext modules, `declaration: true`
- [ ] `biome.json` — lint + format, organized imports, no unused variables
- [ ] `vitest.config.ts` — test environment, coverage, TypeScript support
- [ ] `package.json` — scripts: `dev`, `build`, `test`, `typecheck`, `lint`, `format`, `check`
- [ ] GitHub Actions: `.github/workflows/ci.yml` for TypeScript (bun setup, typecheck, lint, test, build)

### Domain Contracts (`src/domain/`)
- [ ] `contracts.ts` — Message, ToolCall, ToolResult, Role, Task, Session, LoopLimits, LoopOutcome, ActionPerformed, TaskReport
- [ ] `events.ts` — RuntimeEventType, RuntimeEvent, EventPayload types
- [ ] `types.ts` — `Result<T, E>`, `Option<T>`, branded IDs (`TaskId`, `SessionId`, `ToolCallId`), `NonEmptyString`
- [ ] `errors.ts` — `ConfigError`, `ProviderError`, `ToolError`, `PermissionDenied`, `CancellationError`, `ValidationError`

### Config (`src/config/`)
- [ ] `schema.ts` — Zod schema for `chad.toml` (all current fields + future extensibility)
- [ ] `loader.ts` — Precedence: defaults → discovered `chad.toml` → explicit `--config`
- [ ] `writer.ts` — Atomic save with preservation (port `save_provider_model` logic)
- [ ] Tests: load/save/validate/precedence/atomic-write

### CLI Bootstrap (`src/cli/`)
- [ ] `index.ts` — Commander setup, global options (`--version`, `--help`, `--workspace`, `--config`, `--verbose`)
- [ ] `commands/run.ts` — Stub: `chad run <task>` → prints "not yet implemented"
- [ ] `commands/tui.ts` — Stub: `chad tui` → prints "not yet implemented"
- [ ] Build: `bun build --compile --outfile chad src/cli/index.ts` → verify binary runs

### Deliverable
```bash
$ ./chad --version
chad 0.2.0-dev
$ ./chad --help
# Shows all commands
$ ./chad run "test"  # exits with code 0, prints stub message
$ ./chad tui         # exits with code 0, prints stub message
```

---

## Phase 2: Gateway & Providers (Weeks 2-3)

### Provider Contracts (`src/gateway/contracts.ts`)
- [ ] `Provider` protocol: `capabilitiesFor(model)`, `request(model, messages, tools)`, `streamRequest(model, messages, tools)`
- [ ] `ModelResponse` — content, toolCalls, usage, model, stopReason
- [ ] `StreamChunk` — type: `content` | `tool_call` | `tool_call_delta` | `usage` | `error`
- [ ] `Capabilities` — streaming, toolCalling, vision, structuredOutput, maxTokens, contextWindow

### Provider Registry (`src/gateway/registry.ts`)
- [ ] `ProviderRegistry` — register/get/list, factory from config
- [ ] Environment variable resolution (ANTHROPIC_API_KEY, OPENAI_API_KEY, etc.)

### Adapters (`src/gateway/adapters/`)
- [ ] `fake.ts` — `FakeProvider` with scripted responses, call recording (port from Python)
- [ ] `anthropic.ts` — Anthropic Messages API, SSE streaming, tool calling
- [ ] `openai.ts` — OpenAI Chat Completions, SSE streaming, tool calling
- [ ] `google.ts` — Gemini generateContent, tool calling (no native stream yet)
- [ ] `nvidia.ts` — NVIDIA NIM (OpenAI-compatible)
- [ ] `lapisllm.ts` — LapisLLM chat completions

### Model Catalog (`src/gateway/catalog.ts`)
- [ ] `fetchProviderCatalog(provider)` — models.dev + NVIDIA live inventory
- [ ] `CatalogModel` — id, name, inputPrice, outputPrice, toolCall, contextLimit, priceStatus
- [ ] `ProviderCatalog` — provider, providerName, models[], liveInventoryVerified, warning
- [ ] Price grouping: FREE / PAID / UNKNOWN

### Tests
- [ ] Unit: each adapter with mocked `fetch` (msw or `vitest` mock)
- [ ] Integration: FakeProvider scripted flows
- [ ] Catalog: mocked HTTP responses for models.dev, NVIDIA inventory

### Deliverable
```bash
$ ./chad provider list
# Shows: nvidia, openai, anthropic, google, lapisllm
$ ./chad provider select nvidia
# Fetches catalog, shows grouped models, saves to chad.toml
```

---

## Phase 3: Runtime & Tools (Weeks 3-5)

### Tool System (`src/runtime/tools/`)
- [ ] `base.ts` — `Tool` protocol, `ToolSpec`, `ToolSchema`, `validateArguments` (zod), `WorkspaceEscape`, `resolveWithin`
- [ ] `registry.ts` — `ToolRegistry` with `register`, `get`, `schemas()`
- [ ] Filesystem tools: `read.ts`, `write.ts`, `edit.ts`, `multiEdit.ts`, `list.ts`, `glob.ts`, `grep.ts`
- [ ] `shell.ts` — `ShellTool` with argument array (never shell string), timeout, output limit
- [ ] `git.ts` — `GitStatusTool`, `GitDiffTool`, `GitLogTool`, `GitCommitTool`, `GitPushTool`
- [ ] `task.ts` — `TaskTool` for subagent delegation (stub for now)

### Permissions & Sandbox (`src/runtime/permissions/`)
- [ ] `policy.ts` — `PermissionPolicy` (allow/ask/deny per tool/pattern), `DefaultDenyPolicy`, `ReadOnlyPolicy`
- [ ] `sandbox.ts` — `SandboxPolicy` interface, `BwrapSandbox` (Linux), `SandboxExecSandbox` (macOS)
- [ ] Integration: `ShellTool` uses sandbox when policy requires

### Agent Loop (`src/runtime/loop.ts`)
- [ ] `AgentLoop` class — constructor(task, provider, registry, model, policy, limits, onEvent)
- [ ] `run(): Promise<TaskReport>` — async iteration with budgets
- [ ] Observe: build messages from task history
- [ ] Decide: `provider.request()` or `provider.streamRequest()`
- [ ] Act: execute tool calls with policy check, sandbox, timeout, output limit
- [ ] Emit events at each step (UserMessageAccepted, ModelRequestStarted, ToolRequested, PermissionRequired, ToolCompleted, IterationCompleted, TaskFinished/Failed/Cancelled)
- [ ] Cancellation: `AbortSignal` / `CancellationToken` propagated to provider stream and tool execution

### Session Management (`src/runtime/sessions/`)
- [ ] `store.ts` — `SessionStore` with `better-sqlite3` (schema compatible with Python version)
- [ ] `manager.ts` — `SessionManager` (create, get, list, resume, fork, delete, compact)

### Context Engine (`src/runtime/context/`)
- [ ] `discovery.ts` — `discoverRoots()`, `findWorkspaceRoot()` (VCS + project markers)
- [ ] `instructions.ts` — `loadInstructionFiles()` (AGENTS.md, CLAUDE.md, chad.toml)
- [ ] `selection.ts` — Context selection, token budgeting, compaction (stub)

### Tests (Critical — parity with Python test_loop.py)
- [ ] Loop completes without tool calls
- [ ] Loop executes tool then completes
- [ ] Unknown tool yields error result then continues
- [ ] Iteration limit stops explicitly
- [ ] Deny policy waits for permission
- [ ] Cancel stops loop
- [ ] Tool exception becomes error result
- [ ] Streaming: tool call deltas aggregated correctly
- [ ] Permission ask → allow → continue
- [ ] Sandbox: bwrap executes command, denies network/filesystem per policy

### Deliverable
```bash
$ ./chad run "Read package.json and summarize"
# Executes full agent loop with FakeProvider, prints TaskReport
$ ./chad run --provider fake "test" --max-iterations 1
# Respects limits
```

---

## Phase 4: CLI & TUI (Weeks 5-7)

### CLI Commands (`src/cli/commands/`)
- [ ] `run.ts` — Full implementation: parse task, build runtime, execute, print report
- [ ] `tui.ts` — Launch Ink app with runtime connection
- [ ] `config.ts` — `chad config get <key>`, `chad config set <key> <value>`, `chad config path`
- [ ] `provider.ts` — `chad provider list`, `chad provider select <provider>`, `chad provider use <model>`
- [ ] `session.ts` — `chad session list`, `chad session resume <id>`, `chad session delete <id>`, `chad session compact <id>`

### TUI — Ink Components (`src/tui/components/`)
- [ ] `Transcript.tsx` — Virtualized list (ink-virtualized), renders: UserMessage, AssistantMessage, ToolCall, ToolResult, SystemMessage, ErrorMessage
- [ ] `Input.tsx` — Multi-line, history (up/down), slash command detection, auto-complete for `/provider`, `/model`, `/session`
- [ ] `StatusBar.tsx` — Provider/model, permission mode, budget usage, activity spinner
- [ ] `ToolCallView.tsx` — Expandable: tool name, arguments (JSON), result (output/error), duration
- [ ] `DiffView.tsx` — Side-by-side diff for Edit/MultiEdit tools
- [ ] `PermissionPrompt.tsx` — Modal: Allow / Allow Always / Deny / Deny Always, shows tool + args preview
- [ ] `ModelSelector.tsx` — `/provider` UI: grouped list, price status, tool support indicator, selection

### TUI — Hooks & App (`src/tui/`)
- [ ] `hooks/useRuntime.ts` — Connects to `AgentLoop` via event stream, manages task state
- [ ] `hooks/useSessions.ts` — Session list, resume, delete
- [ ] `hooks/useSlashCommands.ts` — Registry of slash commands with handlers
- [ ] `app.tsx` — Main Ink `<App>`, layout: Header → Transcript → StatusBar → Input → Footer
- [ ] `commands/` — Slash command implementations: `/provider`, `/model`, `/compact`, `/rewind`, `/cd`, `/session`, `/help`, `/config`, `/status`

### TUI — Event Handling
- [ ] User submits task → `runtime.submit(task)` → events flow → Transcript updates
- [ ] Streaming content → incremental AssistantMessage update
- [ ] ToolRequested → PermissionPrompt (if ask) OR ToolCallView (if allow)
- [ ] ToolCompleted → ToolCallView updates with result
- [ ] IterationCompleted → StatusBar updates budget
- [ ] TaskFinished → final answer in Transcript, Input re-enabled
- [ ] Ctrl+C → `runtime.cancel()` → TaskCancelled event

### Tests
- [ ] TUI renders without runtime (standalone mode)
- [ ] Slash commands execute handlers
- [ ] `/provider` fetches catalog, displays groups, saves selection
- [ ] Permission prompt blocks tool call until allow
- [ ] Streaming content renders incrementally
- [ ] Tool call view shows args/result correctly

### Deliverable
```bash
$ ./chad tui
# Launches Ink TUI, connected to runtime
# User types task → sees streaming → tool calls → results → final answer
# /provider works, saves to chad.toml
# Ctrl+C cancels current task
```

---

## Phase 5: Context, Memory, Persistence (Weeks 7-9)

### Session Persistence
- [ ] `SessionStore` — Full CRUD: create, get, list, update, delete
- [ ] Events, messages, tool results persisted per task
- [ ] `SessionManager.resume(sessionId)` — rebuilds Task from store, continues loop

### Context Compaction
- [ ] `/compact` slash command — triggers context summarization
- [ ] Auto-compact when token budget exceeded (configurable threshold)
- [ ] `/rewind` — revert to earlier message, fork new timeline

### Instruction Loading
- [ ] `loadInstructionFiles()` returns prioritized instructions
- [ ] Injected into system prompt at task start
- [ ] Trust boundaries: project instructions cannot override security policy

### Workspace Discovery
- [ ] `findWorkspaceRoot()` from cwd or `--workspace`
- [ ] Monorepo support: multiple roots, nearest wins

### Tests
- [ ] Session create → run → persist → resume → continue
- [ ] Compact reduces context size, preserves key facts
- [ ] Rewind creates fork, original session unchanged
- [ ] Instructions loaded and injected into system prompt

### Deliverable
```bash
$ ./chad run "task 1"
$ ./chad session list
# Shows session with task 1
$ ./chad session resume <id>
# Continues from where it left off
$ ./chad tui
# /compact works, /rewind works
```

---

## Phase 6: Packaging & Distribution (Weeks 9-11)

### Build
- [ ] `bun build --compile --outfile chad src/cli/index.ts` — single binary
- [ ] Cross-compile: `bun build --compile --target=linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`
- [ ] Verify binary runs on clean VM (no Node/bun installed)

### Debian Package
- [ ] Update `scripts/build_deb.py` — input is `chad` binary, not Python package
- [ ] Control file: `Depends: libc6, libstdc++6` (no python3)
- [ ] Install: `/usr/bin/chad`, `/usr/share/man/man1/chad.1`, `/usr/share/bash-completion/completions/chad`, `/usr/share/zsh/site-functions/_chad`
- [ ] `scripts/build_apt_repo.py` — sign with GPG, update repository

### GitHub Actions
- [ ] `.github/workflows/ci.yml` — bun setup, typecheck, lint, test, build
- [ ] `.github/workflows/release.yml` — on tag: build binaries, create GitHub Release, publish to npm (optional), trigger Debian build
- [ ] `.github/workflows/apt-deploy.yml` — deploy signed .deb to APT repo

### Installation Site
- [ ] Update `scripts/render_site.py` — new install instructions: `bun install -g chad` or `curl -fsSL https://chad.sh/install.sh | bash`
- [ ] Download links for versioned binaries
- [ ] APT repository instructions

### Verification
- [ ] Clean Ubuntu 24.04 VM: `curl | bash` → `chad --version` → `chad run "test"` → `chad tui`
- [ ] Clean Debian 12 VM: `apt install chad` → same verification
- [ ] macOS: `brew install chad` (if formula added) or binary download

### Deliverable
- Signed `.deb` in APT repository
- GitHub Release with binaries for 4 platforms
- Installation site updated and verified

---

## Phase 7: Python Removal & Cleanup (Week 11-12)

- [ ] Delete `src/chad/` (Python)
- [ ] Delete `tests/` (Python)
- [ ] Delete `pyproject.toml`
- [ ] Keep `scripts/build_apt_repo.py`, `scripts/render_site.py` — document as "repo maintenance scripts, not runtime"
- [ ] Update all `.md` docs: README, AGENTS.md, CLAUDE.md, architecture.md, installation.md, etc.
- [ ] Update ROADMAP.md — mark milestones complete
- [ ] Verify zero Python imports in TypeScript codebase

---

## GitHub Issues to Create

| Phase | Issue Title | Labels |
|---|---|---|
| 1 | chore: Initialize TypeScript project with bun, tsconfig, biome, vitest | setup, foundation |
| 1 | feat: Implement domain contracts (Message, ToolCall, ToolResult, Task, Session, Events) | domain, contracts |
| 1 | feat: Implement config loader/writer with chad.toml compatibility | config |
| 1 | feat: Minimal CLI with chad run/tui stubs | cli |
| 2 | feat: Provider contracts and registry | gateway, providers |
| 2 | feat: Anthropic provider adapter with streaming | gateway, anthropic |
| 2 | feat: OpenAI/Google/NVIDIA/LapisLLM provider adapters | gateway, providers |
| 2 | feat: FakeProvider for deterministic tests | gateway, testing |
| 2 | feat: Model catalog (models.dev + NVIDIA inventory) | gateway, catalog |
| 3 | feat: Tool system (registry, validation, base tools) | runtime, tools |
| 3 | feat: Filesystem tools (Read, Write, Edit, MultiEdit, List, Glob, Grep) | runtime, tools |
| 3 | feat: Shell tool with sandbox integration (bwrap) | runtime, tools, security |
| 3 | feat: Git tools (Status, Diff, Log, Commit, Push) | runtime, tools |
| 3 | feat: Permission policy (allow/ask/deny) and sandbox policy | runtime, security |
| 3 | feat: AgentLoop with budgets, cancellation, event emission | runtime, loop |
| 3 | feat: SessionStore with better-sqlite3 (schema compat) | runtime, persistence |
| 3 | feat: Context discovery and instruction loading | runtime, context |
| 4 | feat: Full CLI commands (run, tui, config, provider, session) | cli |
| 4 | feat: Ink TUI — Transcript, Input, StatusBar components | tui |
| 4 | feat: Ink TUI — ToolCallView, DiffView, PermissionPrompt | tui |
| 4 | feat: Ink TUI — ModelSelector for /provider | tui |
| 4 | feat: Connect TUI to AgentLoop via events | tui, runtime |
| 4 | feat: Slash commands (/provider, /model, /compact, /rewind, /cd, /session) | tui |
| 5 | feat: Session resume/fork/compact | runtime, sessions |
| 5 | feat: Context compaction (/compact) and rewind (/rewind) | runtime, context |
| 6 | chore: Bun build --compile for 4 platforms | packaging |
| 6 | chore: Update Debian packaging for binary | packaging, debian |
| 6 | chore: Update GitHub Actions for TypeScript CI/CD | ci |
| 6 | chore: Update installation site | docs, site |
| 7 | chore: Remove Python runtime, update all docs | cleanup |

---

## Success Metrics (Definition of Done)

| Metric | Target |
|---|---|
| TypeScript typecheck | `tsc --noEmit` passes with 0 errors |
| Lint | `biome check` passes with 0 errors |
| Tests | All 113+ tests ported and passing |
| `chad run` | Executes agent loop with real provider, prints report |
| `chad tui` | Launches Ink TUI, streaming works, tool calls visible, permissions work |
| `/provider` | Fetches catalog, groups by price, saves to chad.toml |
| Session resume | Create → run → persist → resume → continue works |
| Binary size | < 50MB (bun compile) |
| Cold start | < 200ms (binary) |
| Debian install | `apt install chad` on clean Ubuntu 24.04/Debian 12 works |
| Zero Python | No Python runtime required for CHAD execution |

---

## Risk Register

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Bun compile fails on some platform | Medium | High | Test early; fallback to `pkg` or Node + esbuild bundle |
| Ink TUI performance on large transcripts | Medium | Medium | Virtualized list, windowing, lazy render from day 1 |
| better-sqlite3 native build fails | Low | High | Prebuild binaries; libsql fallback |
| Provider streaming API differences | Medium | Medium | Normalize in adapter; zod validate responses |
| Sandbox (bwrap) not available on target | Low | High | Detect at runtime; graceful degradation with warning |
| Migration scope creep | High | High | Strict phase gates; no new features until parity |

---

## Team Allocation (Suggested)

| Role | Phase 1 | Phase 2 | Phase 3 | Phase 4 | Phase 5 | Phase 6 |
|---|---|---|---|---|---|---|
| Lead/Architect | 100% | 50% | 50% | 50% | 30% | 20% |
| Runtime Engineer | 20% | 100% | 100% | 30% | 50% | 20% |
| TUI Engineer | 10% | 10% | 30% | 100% | 30% | 10% |
| Platform/Packaging | 10% | 10% | 10% | 10% | 20% | 100% |

---

## Notes

- **No feature parity before Phase 4** — TUI is the integration point; invest in Ink patterns early
- **Test-first for runtime** — Port Python tests as TypeScript specs before implementation
- **FakeProvider is critical** — All loop tests must run without network/API keys
- **Schema compatibility** — SessionStore must read Python-created sessions; write same schema
- **Document as you go** — Update `docs/architecture.md` (TypeScript version) each phase