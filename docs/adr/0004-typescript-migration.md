# ADR-0004: Migrate CHAD from Python to TypeScript/Node.js

- Status: Accepted
- Date: 2026-12-13
- Owners: CHAD maintainers

## Context

CHAD was originally designed as a Python-first application with selective Rust components (ADR-0001). The current codebase implements:
- CLI entry point (`chad run`, `chad tui`)
- Agent runtime with bounded observe/decide/act loop
- Provider-neutral model gateway (Anthropic, OpenAI, Google, NVIDIA, LapisLLM, Fake)
- Tool system (Read, List, Glob, Grep, Edit, Shell, Git)
- Textual-based TUI (standalone shell, not yet connected to runtime)
- SQLite persistence for sessions
- TOML configuration with workspace discovery
- Debian packaging and APT repository

However, the reference implementation for a terminal coding agent — Claude Code — is built on **TypeScript/Node.js** and distributed via npm. This is not coincidental. The TypeScript ecosystem provides decisive advantages for this class of application:

1. **Native async/await and streaming** — Essential for real-time token streaming from LLM providers, tool call streaming, and responsive TUI updates. Python's async ecosystem is capable but Node.js has first-class streaming primitives (`ReadableStream`, `TransformStream`, Web Streams API) that map directly to provider SSE endpoints.

2. **Terminal UI frameworks** — Ink (React for CLIs), blessed, and Textual (Python) exist, but the TypeScript ecosystem has better React-based terminal components (ink, react-blessed) that enable component composition, state management, and hot-reloading during development. Claude Code's TUI demonstrates React-like patterns.

3. **Provider SDKs and tooling** — All major LLM providers (Anthropic, OpenAI, Google, AWS Bedrock, Azure, Vertex) publish **TypeScript-first** SDKs with full type definitions. Python SDKs often lag or are community-maintained.

4. **Model Context Protocol (MCP)** — The MCP specification and reference implementations are in TypeScript. Building MCP server/client support is significantly easier in the native language of the protocol.

5. **Distribution and installation** — `npm install -g` / `npx` / `bunx` provide zero-config cross-platform installation. Python's `pipx` works but requires Python runtime on target machines. The CHAD Debian package adds packaging complexity that `npm`/`bun` eliminate for Node.js applications.

6. **Developer experience** — TypeScript's structural typing, discriminated unions, and inference model domain concepts (messages, tool calls, provider responses) more precisely than Python's type hints. The `tsc --noEmit` check catches contract violations at edit time.

7. **Ecosystem alignment** — The agent-tool-use pattern (function calling, structured output, streaming) was designed for and is best expressed in TypeScript. The `zod`/`valibot`/`arktype` validation libraries provide runtime validation that composes with static types.

8. **Single-language stack** — Moving to TypeScript eliminates the Python/TypeScript boundary if we ever add a web dashboard, VS Code extension, or GitHub Action. The agent runtime can be imported directly in any JS/TS environment.

## Options Considered

1. **Stay Python-first, add TypeScript only for TUI** — Keep runtime in Python, rewrite TUI in Ink/React. Rejected: creates a language boundary at the most critical interface (runtime ↔ TUI events), duplicates domain models, complicates testing and debugging.

2. **Incremental migration: Python runtime + TypeScript CLI/TUI** — Use `python -m` subprocess or gRPC for runtime↔TUI communication. Rejected: adds serialization overhead, latency, and operational complexity (two processes, stdin/stdout framing, crash handling).

3. **Full migration to TypeScript/Node.js** — Rewrite all components in TypeScript, targeting Node.js LTS (v22+). Use Bun for faster installs/runs if compatible. Rejected only if profiling shows Python runtime is a bottleneck (it isn't — network latency dominates).

4. **Full migration to Rust** — Rejected per ADR-0001: Rust only for measured bottlenecks. The agent runtime is I/O-bound (LLM API, filesystem, subprocess), not CPU-bound.

## Decision

**Migrate CHAD entirely to TypeScript/Node.js.**

### Target Stack

| Layer | Choice | Rationale |
|---|---|---|
| Runtime | Node.js 22 LTS (or 20 LTS minimum) | Active LTS until 2027-04, native `fetch`, Web Streams, `--experimental-strip-types` |
| Package Manager | **bun** (preferred) / npm fallback | Fast installs, native TypeScript execution, single binary, compatible with npm registry |
| Build | `tsc --noEmit` for typecheck, `bun build` / `esbuild` for bundle | No separate transpile step needed with bun; esbuild for npm compatibility |
| Test | `bun test` / `vitest` | Native, fast, snapshot support, TypeScript-native |
| Lint/Format | `biome` (preferred) / `eslint` + `prettier` | Biome: fast, integrated, no config churn; single tool for lint+format |
| TUI Framework | **Ink** (React for CLIs) | Component-based, stateful, React ecosystem, used by Claude Code (inferred), hot reload in dev |
| Validation | `zod` v4 or `valibot` | Schema validation with TypeScript inference, composes with provider contracts |
| CLI Parser | `commander` or `oclif` | Mature, subcommands, help generation, TypeScript types |
| Config | TOML (`@iarna/toml` or `smol-toml`) | Preserve `chad.toml` compatibility for users |
| Persistence | `better-sqlite3` (sync) or `libsql` (async) | SQLite without heavy deps; libsql for future sync |
| Logging | `pino` | Structured JSON, fast, pretty print for dev |
| HTTP | Native `fetch` + `undici` (Node) / `bun` native | No axios/got dependency; Web Standards compliant |
| Streaming | Web Streams API (`ReadableStream`, `TransformStream`) | Native in Node 18+, maps to provider SSE |

### Architecture Target (TypeScript)

```text
src/
  cli/                    # Commander-based CLI entry points
    commands/
      run.ts              # chad run <task>
      tui.ts              # chad tui
      config.ts           # chad config get/set
      provider.ts         # chad provider list/select
      session.ts          # chad session list/resume/delete
    index.ts              # Main CLI bootstrap
  domain/                 # Pure domain models, no external deps
    contracts.ts          # Message, ToolCall, ToolResult, Role, Task, Session
    events.ts             # RuntimeEvent (UserMessageAccepted, ModelRequestStarted, ToolRequested, PermissionRequired, ToolCompleted, IterationCompleted, TaskFinished/Failed/Cancelled)
    types.ts              # Branded types, Result<T,E>, Option<T>
    errors.ts             # Domain errors (ConfigError, ProviderError, ToolError, PermissionDenied, CancellationError)
  runtime/                # Agent runtime (independent of TUI/CLI)
    loop.ts               # AgentLoop: observe/decide/act with budgets, cancellation
    provider.ts           # Provider protocol + registry
    tools/
      registry.ts         # ToolRegistry
      base.ts             # Tool protocol, ToolSpec, validation
      filesystem.ts       # Read, Write, Edit, MultiEdit, List, Glob, Grep
      shell.ts            # Shell (with sandbox integration)
      git.ts              # GitStatus, GitDiff, GitLog, GitCommit, GitPush
      task.ts             # Task/Subagent tool
      mcp.ts              # MCP client tools
    context/
      discovery.ts        # Workspace root discovery (VCS markers)
      instructions.ts     # AGENTS.md/CLAUDE.md loading
      selection.ts        # Context selection, budgeting, compaction
    permissions/
      policy.ts           # PermissionPolicy (allow/ask/deny), SandboxPolicy
      sandbox.ts          # bwrap (Linux), sandbox-exec (macOS) integration
    sessions/
      store.ts            # SessionStore (SQLite via better-sqlite3)
      manager.ts          # SessionManager (create, resume, fork, compact)
  gateway/                # Model provider gateway
    contracts.ts          # Provider protocol, ModelResponse, Capabilities, StreamChunk
    registry.ts           # ProviderRegistry
    adapters/
      anthropic.ts
      openai.ts
      google.ts
      nvidia.ts
      lapisllm.ts
      fake.ts             # Deterministic test provider
    catalog.ts            # Model discovery (models.dev, NVIDIA inventory)
    streaming.ts          # SSE parsing, tool call streaming aggregation
  tui/                    # Ink-based TUI
    components/
      Transcript.tsx      # Message list with streaming, tool call display
      Input.tsx           # Multi-line input with history, slash commands
      StatusBar.tsx       # Provider/model, permissions, budget, activity
      ToolCallView.tsx    # Expandable tool call with args/result
      DiffView.tsx        # Side-by-side diff for edits
      PermissionPrompt.tsx # Ask/Allow/Deny with preview
      ModelSelector.tsx   # /provider UI
    hooks/
      useRuntime.ts       # Connect to AgentLoop via events
      useSessions.ts      # Session list/resume
    app.tsx               # Main Ink App
    commands/             # Slash command implementations
  config/
    schema.ts             # Zod schema for chad.toml
    loader.ts             # Load with precedence (defaults → discovered → explicit)
    writer.ts             # Atomic save with preservation
  security/
    redaction.ts          # Secret patterns, redaction
    paths.ts              # Workspace boundary, symlink resolution
    audit.ts              # Action logging
  utils/
    streams.ts            # Stream helpers (tee, buffer, transform)
    async.ts              # CancellationToken, Timeout, Retry
    fs.ts                 # Safe fs helpers
```

### Migration Strategy

**Phase 0 — Audit & Characterization (Current)**
- Map all Python modules, contracts, tests
- Write characterization tests for critical paths
- Document existing behavior as executable specs

**Phase 1 — Foundation TypeScript**
- `bun init` + `tsconfig.json` + `biome.json` + `vitest.config.ts`
- Define domain contracts (messages, tools, events, errors) in `domain/`
- Implement `ConfigLoader` with TOML, preserving `chad.toml` compatibility
- Minimal `chad` CLI with `chad --version`, `chad --help`, `chad run --help`

**Phase 2 — Gateway & Providers**
- Port provider contracts and adapters (Anthropic, OpenAI, Google, NVIDIA, LapisLLM, Fake)
- Port model catalog (models.dev + NVIDIA inventory)
- Preserve `/provider` TUI command behavior
- Unit tests with `FakeProvider`, integration tests with mocked HTTP

**Phase 3 — Runtime & Tools**
- Implement `AgentLoop` with budgets, cancellation, event emission
- Port tool registry, validation, and all tools (Read, Write, Edit, MultiEdit, List, Glob, Grep, Shell, Git)
- Implement `PermissionPolicy` (allow/ask/deny) and `SandboxPolicy` (bwrap integration)
- Comprehensive loop tests (cancel, limits, permissions, tool errors, streaming)

**Phase 4 — CLI & TUI**
- Port CLI commands (`run`, `tui`, `config`, `provider`, `session`)
- Build Ink TUI: Transcript, Input, StatusBar, ToolCallView, DiffView, PermissionPrompt
- Connect TUI to `AgentLoop` via event stream
- Implement slash commands (`/provider`, `/model`, `/compact`, `/help`, `/cd`, `/session`)

**Phase 5 — Context, Memory, Persistence**
- Port workspace discovery, instruction loading (AGENTS.md/CLAUDE.md)
- Implement `SessionStore` with `better-sqlite3`
- Session resume, fork, compact (`/compact`, `/rewind`)
- Context selection and budgeting

**Phase 6 — Packaging & Distribution**
- `bun build` → single executable or `package.json` `"bin"` entry
- Update GitHub Actions: `bun` setup, build, test, `npm publish` / GitHub Release
- Debian package: `bun build --compile` produces standalone binary → simpler `.deb`
- APT repository: sign binary package, update `build_apt_repo.py` (can remain Python for repo mgmt)
- Installation site: update for `bun install -g chad` / `curl | bash` with bun

**Phase 7 — Python Removal**
- After parity verified: delete `src/chad/`, `tests/` (Python), `pyproject.toml`
- Keep `scripts/build_apt_repo.py`, `scripts/render_site.py` if still needed (document separately)
- Update all docs, README, installation guide

## Consequences

### Positive
- **Unified language** across runtime, TUI, CLI, gateway, tools
- **Native streaming** from providers to TUI without serialization boundaries
- **Type-safe contracts** caught at compile time (`tsc --noEmit`)
- **Single binary distribution** via `bun build --compile` (no Python runtime needed on target)
- **Faster CI** (bun install + test ~2-3x faster than pip + pytest)
- **MCP native support** — can implement MCP client/server directly
- **Ecosystem alignment** — provider SDKs, tooling, community examples all TypeScript
- **Hot reload in dev** — `bun --watch` restarts TUI/runtime instantly

### Negative
- **Migration effort** — ~3-4 months for full parity (estimated)
- **Learning curve** — team must be proficient in TypeScript, React/Ink patterns
- **Bun maturity** — Bun 1.x is stable but younger than Node; fallback to Node/esbuild documented
- **Native deps** — `better-sqlite3` requires C++ toolchain on install (mitigated by bun's native build)
- **Debian packaging change** — binary vs Python package; simpler but different workflow

### Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Bun breaking changes | Pin `bun` version in `package.json`; test on Node 22 LTS as fallback |
| `better-sqlite3` compile failures | Prebuild for linux/x64, linux/arm64; provide fallback to `libsql` (pure JS) |
| Ink TUI performance on large transcripts | Virtualized list (`ink-virtualized`), windowing, lazy render |
| Streaming backpressure | Use `TransformStream` with `highWaterMark`, bounded buffers |
| Provider SDK typing drift | Pin SDK versions; use `zod` to validate responses at runtime |
| Loss of Python maintenance scripts | Keep `scripts/*.py` for repo mgmt (APT, site) — documented as exceptions |

## Revisit When

- A representative workload demonstrates TypeScript/Node.js is a material bottleneck (unlikely — I/O bound)
- Bun reaches 2.0 with breaking changes requiring migration
- A native capability (e.g., seccomp, eBPF) requires Rust — add as isolated native module via `node:addon-api` or `napi-rs`, not as full rewrite

## Compatibility Requirements

1. **`chad.toml`** — Must load existing configs without migration (fields: provider, model, max_iterations, max_requests, max_tool_calls, max_wall_clock_seconds, max_output_bytes, log_level)
2. **Session data** — SQLite schema compatible; `SessionStore` reads v1 sessions
3. **Provider selection** — `/provider use <n>` saves to same `chad.toml` location
4. **CLI flags** — `--workspace`, `--config`, `--verbose`, `run`, `tui` preserved
5. **Fake provider** — Deterministic responses for tests preserved
6. **Debian package** — `chad` binary installs to `/usr/bin/chad`, man page, shell completions

## Success Criteria

- [ ] All 113 existing Python tests ported and passing in TypeScript
- [ ] `chad run "task"` executes agent loop with real provider (Anthropic/OpenAI)
- [ ] `chad tui` launches Ink TUI connected to runtime, displays streaming, tool calls, permissions
- [ ] `/provider` in TUI fetches catalog, groups by price, saves selection to `chad.toml`
- [ ] Session create/list/resume works end-to-end
- [ ] `bun build --compile` produces working binary on Linux x64/arm64, macOS
- [ ] Debian package builds and installs on clean Ubuntu 24.04/Debian 12 VM
- [ ] CI passes: typecheck, lint, test, build, package
- [ ] Zero Python runtime dependency in production package