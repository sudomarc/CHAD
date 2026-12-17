# CHAD TypeScript Architecture

> Target architecture for CHAD after migration to TypeScript/Node.js (ADR-0004).
> This document describes the **intended** architecture. The Python implementation in `src/chad/` remains the current reality until migration completes.

## Goals

CHAD is a local-first coding agent with a TUI, a TypeScript orchestration layer, interchangeable model providers, repository tools, and explicit security policy. The architecture must work across repositories without assuming a particular language or framework.

## High-Level Components

```text
┌─────────────────────────────────────────────────────────────────┐
│                        CLI / Entry Points                       │
│  chad run | chad tui | chad config | chad provider | chad session │
└──────────────────────────┬──────────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────────┐
│                        Agent Runtime                            │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐             │
│  │  AgentLoop  │  │ ToolRegistry│  │ Permission  │             │
│  │ (observe/   │  │  + Tools    │  │  Policy     │             │
│  │  decide/act)│  │             │  │ (allow/ask/ │             │
│  └──────┬──────┘  └──────┬──────┘  │  deny)      │             │
│         │                │         └──────┬──────┘             │
│         ▼                ▼                ▼                    │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │                  Event Bus (RuntimeEvent)               │   │
│  └─────────────────────────────────────────────────────────┘   │
└──────────────────────────┬──────────────────────────────────────┘
                           │
         ┌─────────────────┼─────────────────┐
         ▼                 ▼                 ▼
┌─────────────────┐ ┌───────────────┐ ┌─────────────────┐
│  Model Gateway  │ │  Persistence  │ │   Context       │
│  (Providers)    │ │  (Sessions)   │ │   Engine        │
└─────────────────┘ └───────────────┘ └─────────────────┘
         │                 │                 │
         ▼                 ▼                 ▼
┌─────────────────────────────────────────────────────────────────┐
│                            TUI (Ink)                            │
│  Transcript │ Input │ StatusBar │ ToolCallView │ DiffView ...  │
└─────────────────────────────────────────────────────────────────┘
```

### 1. CLI / Bootstrap
Process startup, configuration loading, workspace selection, command dispatch. Thin layer over runtime.

### 2. TUI (Terminal User Interface)
Presentation and user interaction. Consumes runtime events, submits user actions. **Independent of runtime** — can be replaced by web UI, VS Code extension, or scripted client.

### 3. Agent Runtime
Conversation state, planning cycle, tool orchestration, budgets, cancellation. **Pure TypeScript, no TUI deps**. Emits typed `RuntimeEvent`s.

### 4. Model Gateway
Provider-neutral contracts and provider adapters. Handles streaming, tool calling, capabilities, errors, timeouts, response normalization.

### 5. Tool System
Validated capabilities for filesystem, shell, Git, search, tests, MCP. Central registry, schema validation, permissions, timeouts, structured results.

### 6. Context Engine
Repository discovery, instruction loading (AGENTS.md/CLAUDE.md), search, context selection, budgeting, compaction.

The discovery (`src/runtime/context/discovery.ts`) finds the root of the workspace and the instructions that apply to a path, with their provenance and their bounds. The instructions are project data: the prompt (`src/runtime/context/instructions.ts`) puts the policy of CHAD first and states, before the instructions, that they cannot change it.

### 7. Security
Permission decisions, workspace policy, secret handling, audit trail, sandbox integration (bwrap/sandbox-exec).

The policy of the secrets is shared by every path that can reach the model context: the tools that read a file, the tools that search the workspace, the patches of Git, and the instruction files of a repository (`src/security/secrets.ts`).

### 8. Persistence
Sessions, event history, configuration metadata, project memory. SQLite via `better-sqlite3`.

### 9. Native Components (Optional)
Rust via `napi-rs` only where measured performance or OS integration warrants (per ADR-0001).

## Dependency Direction

```
Presentation (TUI/CLI) → Application Interfaces → Domain Contracts
Provider Adapters → Domain Contracts
Tool Implementations → Domain Contracts
Runtime → Domain Contracts
```

**The runtime must not import TUI implementation details.**
**Provider adapters must not own session state or tool policy.**

## Domain Contracts (`src/domain/contracts.ts`)

```typescript
// Branded types for type safety
type TaskId = string & { readonly __brand: unique symbol };
type SessionId = string & { readonly __brand: unique symbol };
type ToolCallId = string & { readonly __brand: unique symbol };
type MessageId = string & { readonly __brand: unique symbol };

// Result type for explicit error handling
type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

// Core message types
type Role = "user" | "assistant" | "system" | "tool";

interface Message {
  id: MessageId;
  role: Role;
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: ToolCallId; // for tool result messages
}

interface ToolCall {
  id: ToolCallId;
  name: string;
  arguments: Record<string, unknown>;
}

interface ToolResult {
  toolCallId: ToolCallId;
  name: string;
  output?: string;
  error?: string;
}

// Task & Session
interface Task {
  id: TaskId;
  description: string;
  status: TaskStatus;
  messages: Message[];
  results: ToolResult[];
  error?: string;
  createdAt: Date;
  updatedAt: Date;
}

type TaskStatus = "pending" | "running" | "waiting_for_permission" | "completed" | "failed" | "cancelled";

// Loop limits
interface LoopLimits {
  maxIterations: number;
  maxRequests: number;
  maxToolCalls: number;
  maxWallClockSeconds: number;
  maxOutputBytes: number;
}

type LoopOutcome = "completed" | "failed" | "cancelled" | "waiting_for_permission" | "stopped";

interface TaskReport {
  taskId: TaskId;
  status: TaskStatus;
  outcome: LoopOutcome;
  iterations: number;
  requests: number;
  toolCalls: number;
  wallClockSeconds: number;
  actions: ActionPerformed[];
  // The files that the tools changed, the checks that ran, and the
  // things that were not verified. A field is empty when nothing fills
  // it: the report never invents a file or a check.
  filesChanged: string[];
  checksRun: string[];
  unverified: string[];
  results: ToolResult[];
  error?: string;
}

interface ActionPerformed {
  kind: "model_request" | "tool_call" | "notice";
  target: string;
  ok: boolean;
  detail: string;
}
```

## The validation of the contracts (`src/domain/schemas.ts`)

The types of the domain exist at compile time only. The data that comes
from the outside — the answer of a provider, a row of the persistence, an
event — is parsed with a schema, and a value that does not match is
refused where it enters.

**The schemas are the source of the types.** Every contract of the domain
has a schema in `src/domain/schemas.ts`, and the TypeScript types are
derived from them:

```typescript
export const ToolResultSchema = z.object({
  toolCallId: ToolCallIdSchema,
  name: z.string(),
  output: z.string().optional(),
  error: z.string().optional(),
  diff: ToolDiffSchema.optional(),
}).readonly();

export type ToolResult = z.infer<typeof ToolResultSchema>;
```

`src/domain/contracts.ts` re-exports the types, so that the application
imports them from one place. The two cannot drift: a change of the schema
changes the type.

**The boundaries.**

| Boundary | What is parsed | What a malformed value causes |
| --- | --- | --- |
| The answer of a provider | The shape of the provider, then the contract of the domain | `ProviderError` of the kind `invalid_response` |
| The fragment of a stream | The shape of the provider, then the chunk of the contract | `ProviderError` of the kind `invalid_response` |
| The row of the persistence | The schema of the record | `CorruptedRecordError`, reported when it is read |
| The event | The schema of the payload of the event | `InvalidEventError`, refused where it is built |

The shape of a provider belongs to its adapter
(`src/gateway/adapters/openai-shape.ts`, and the shapes of Anthropic and
Google in their own adapter): the contracts of the domain hold no
provider-specific HTTP object.

The shape of a provider asks for the fields it needs. An answer of the
OpenAI-compatible APIs carries the message of the model, and a fragment
of its stream carries the delta that follows it: the two are two shapes,
and a choice without a message is a malformed answer, and not an empty
answer. A block of Anthropic that says that it is a text carries its
text; a block that CHAD does not know is accepted, because the API adds
them. A fragment that carries neither a choice nor a usage is not a
fragment of an answer, and it is refused.

The failure of a malformed answer is not retried: the same answer would be
read the same way.

The elapsed times of a run are measured with a monotonic clock: the clock
of the system can step backwards, and a negative duration would be
refused by the contract of the events.

### The budgets of a run (`src/runtime/budgets.ts`)

The budgets of a run are maxima, and not checks between two iterations:

- the wall clock is a deadline: a timer stops the run when it is reached, whether the runtime is waiting for the provider or for a tool. The report says that the wall clock was exhausted, and not that the run was cancelled;
- the number of the calls of tool never exceeds its limit: the call is refused before it is counted;
- the limit of the output counts the bytes of the UTF-8 encoding, and the output that is kept — with the text that marks the truncation — never exceeds it;
- the limits are checked where they are given to the runtime (`validateLoopLimits`): they must be positive and finite, and the counts must be whole numbers.

The budgets are checked in a fixed order — the wall clock, the iterations, the requests, the calls of tool — and a run that reaches several of them at once reports the one that comes first in this order.

### The report of a run (`src/runtime/report.ts`)

The report is the last thing the user reads: it must say what happened, and nothing else.

The ledger of the run keeps the facts — the files that the tools changed, the commands they ran, the calls that failed — and the report is built from them:

- `filesChanged` holds the absolute path of every file that a tool changed;
- `checksRun` holds the commands that ran, with their outcome: `bun test — passed`, or `bun test — failed: …`;
- `unverified` holds the things that were not verified in this run: a tool that failed, a call that was announced and never executed, a file that was changed and not read back, and an answer that says that a check ran when no check ran.

A call that never ran is not a tool that failed: the report says `the call of the tool X was not completed: …` for a refusal, a limit or a cancellation, and `the tool X failed: …` for a tool that ran and failed.

A run that changed nothing reports nothing.

## Runtime Events (`src/domain/events.ts`)

```typescript
type RuntimeEventType =
  | "user_message_accepted"
  | "model_request_started"
  | "model_response_received"
  | "tool_requested"
  | "permission_required"
  | "tool_completed"
  | "iteration_completed"
  | "task_finished"
  | "task_failed"
  | "task_cancelled";

interface RuntimeEvent<T = unknown> {
  type: RuntimeEventType;
  timestamp: Date;
  payload: T;
}

// Payloads
interface UserMessageAcceptedPayload { task: string; }
interface ModelRequestStartedPayload { request: number; }
interface ModelResponseReceivedPayload { toolCalls: number; contentLength: number; error?: string; }
interface ToolRequestedPayload { tool: string; arguments: Record<string, unknown>; }
interface PermissionRequiredPayload { tool: string; arguments: Record<string, unknown>; }
interface ToolCompletedPayload { tool: string; ok: boolean; error?: string; durationMs: number; }
interface IterationCompletedPayload { iteration: number; }
interface TaskFinishedPayload { report: TaskReport; }
interface TaskFailedPayload { error: string; }
interface TaskCancelledPayload { reason: string; }
```

Every payload has a schema, and the type of the payload is derived from
it. `createRuntimeEvent()` builds an event and checks its payload: an
event of the wrong shape is refused where it is built, and not in the
client that receives it.

## Tool System (`src/runtime/tools/`)

### Tool Protocol
```typescript
interface ToolSpec {
  name: string;
  description: string;
  inputSchema: ZodSchema; // zod v4 schema for validation + inference
  risk: "read" | "write" | "execute" | "dangerous";
  permission: "read-only" | "ask" | "policy-authorized";
  timeoutSeconds: number;
}

interface Tool {
  spec: ToolSpec;
  call(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult>;
}

interface ToolContext {
  workspaceRoot: string;
  sessionId: SessionId;
  abortSignal: AbortSignal;
  permissions: PermissionPolicy;
  sandbox: SandboxPolicy;
}
```

### Built-in Tools
| Tool | Risk | Permission | Description |
|---|---|---|---|
| `read` | read | read-only | Read file contents |
| `write` | write | ask | Create/write file |
| `edit` | write | ask | String-replace edit |
| `multi_edit` | write | ask | Multiple edits in one file |
| `list` | read | read-only | List directory |
| `glob` | read | read-only | Find files by pattern |
| `grep` | read | read-only | Search file contents |
| `shell` | execute | ask | Execute command (bounded; sandboxed when the policy enables it) |
| `git_status` | read | read-only | Git status |
| `git_diff` | read | read-only | Git diff |
| `git_log` | read | read-only | Git log |
| `git_commit` | write | ask | Git commit |
| `git_push` | execute | ask | Git push |
| `task` | execute | ask | Delegate to subagent |

## Model Gateway (`src/gateway/`)

### Provider Protocol
```typescript
interface Provider {
  readonly name: string;
  capabilitiesFor(model: string): ProviderCapabilities;
  request(model: string, messages: Message[], tools: ToolSchema[]): Promise<ModelResponse>;
  // Optional: a provider that does not implement it has no native stream.
  streamRequest?(model: string, messages: Message[], tools: ToolSchema[]): AsyncIterable<StreamChunk>;
}

interface ProviderCapabilities {
  model: string;
  provider: string;
  streaming: boolean;
  toolCalling: boolean;
  vision: boolean;
  structuredOutput: boolean;
  maxTokens: number;
  contextWindow: number;
}

interface ModelResponse {
  content: string;
  toolCalls: ToolCall[];
  usage?: { inputTokens: number; outputTokens: number };
  stopReason: "end_turn" | "max_tokens" | "tool_use" | "error";
  model: string;
}

type StreamChunk =
  | { type: "content"; text: string }
  | { type: "tool_call"; toolCall: ToolCall }
  | { type: "tool_call_delta"; toolCallId: string; partial: Partial<ToolCall> }
  | { type: "usage"; usage: { inputTokens: number; outputTokens: number } }
  // The reason why the provider stopped the stream: a stream that was cut
  // by the limit of the tokens is not a finished answer.
  | { type: "stop_reason"; stopReason: ModelResponse["stopReason"] }
  | { type: "error"; error: Error };
```

### The reasons why a provider stopped (`src/gateway/stop-reason.ts`)

Every provider names the end of its answer in its own way. The adapters translate it into the four reasons the runtime knows: `end_turn` (the answer is complete), `max_tokens` (the answer was cut), `tool_use` (the answer asks for a tool) and `error` (the answer failed).

The reason travels with the stream, in a `stop_reason` chunk. A stream that ends because the model reached the limit of its tokens would otherwise be reported as a finished answer.

### Provider Registry
```typescript
class ProviderRegistry {
  register(name: string, factory: () => Provider): void;
  get(name: string): Provider | undefined;
  list(): string[];
  createFromConfig(config: Config): Provider;
}
```

### Failures of the providers (`src/gateway/errors.ts`)
```typescript
type ProviderErrorKind =
  | "authentication" | "permission" | "rate_limit" | "timeout"
  | "invalid_request" | "invalid_response" | "unavailable_model"
  | "server" | "network" | "unknown";

class ProviderError extends ChadError {
  readonly provider: string;
  readonly statusCode?: number;
  readonly kind: ProviderErrorKind;
}

function providerErrorFromStatus(provider: string, status: number, detail: string): ProviderError;
function providerErrorFrom(provider: string, error: unknown): ProviderError;
function isRetryableProviderError(error: unknown): boolean;
```

## Configuration (`src/config/`)

### chad.toml Schema (Zod)
```typescript
const ConfigSchema = z.object({
  provider: z.string().optional(),
  model: z.string().optional(),
  maxIterations: z.int().positive().default(10),
  maxRequests: z.int().positive().default(20),
  maxToolCalls: z.int().positive().default(40),
  maxWallClockSeconds: z.number().positive().default(600),
  maxOutputBytes: z.int().positive().default(1_000_000),
  logLevel: z.enum(["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]).default("INFO"),
  // Future: permissions, sandbox, context, etc.
});
```

### Precedence
1. Built-in defaults
2. Discovered `chad.toml` (walk up from workspace)
3. Explicit `--config` path
4. CLI flags (future)

## Persistence (`src/runtime/sessions/store.ts`)

### SQLite Schema (Compatible with Python version)
```sql
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id)
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  type TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  payload TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id)
);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_call_id TEXT,
  message_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id)
);

CREATE TABLE tool_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  name TEXT NOT NULL,
  output TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id)
);
```

## Security (`src/security/`)

### Permission Policy
```typescript
type PermissionDecision = "allow" | "ask" | "deny";

interface PermissionRule {
  tool: string; // exact name or glob pattern
  decision: PermissionDecision;
  patterns?: Record<string, string>; // argument patterns
}

class PermissionPolicy {
  constructor(rules: PermissionRule[]);
  decide(tool: string, args: Record<string, unknown>): PermissionDecision;
}
```

### Sandbox Policy
```typescript
interface SandboxPolicy {
  readonly enabled: boolean;
  readonly network: NetworkPolicy;
  readonly filesystem: FilesystemPolicy;
  readonly credentials: CredentialsPolicy;
}

interface NetworkPolicy {
  allowUnixSockets: string[];
  allowAllUnixSockets: boolean;
  allowLocalBinding: boolean;
  allowedDomains: string[];
  httpProxyPort?: number;
  socksProxyPort?: number;
}
```

## TUI Architecture (`src/tui/`)

### Component Hierarchy
```tsx
<App>
  <Header showClock />
  <Transcript>
    <MessageList>
      <UserMessage />
      <AssistantMessage streaming={true} />
      <ToolCallView expanded={false} />
      <ToolResultView />
      <SystemMessage />
      <ErrorMessage />
    </MessageList>
  </Transcript>
  <StatusBar provider={} model={} permissions={} budget={} activity={} />
  <Input
    multiline
    history={[]}
    onSubmit={handleSubmit}
    onSlashCommand={handleSlashCommand}
  />
  <Footer />
  {permissionPrompt && <PermissionPrompt />}
  {modelSelector && <ModelSelector />}
</App>
```

### Event Flow
```
User Input → Slash Command? → handleSlashCommand
         → Task Submit   → runtime.submit(task)
                                    ↓
                    RuntimeEvent stream → useRuntime hook → State updates
                                    ↓
                    Transcript re-renders incrementally
```

### Slash Commands
| Command | Description |
|---|---|
| `/provider [provider]` | Browse models, grouped by price |
| `/provider providers` | List catalog providers |
| `/provider use <n>` | Save model from catalog |
| `/model [model]` | Show/set current model |
| `/compact` | Compact context |
| `/rewind [n]` | Rewind to message n |
| `/cd <path>` | Change workspace |
| `/session list|resume|delete|compact` | Session management |
| `/config get|set|path` | Config management |
| `/status` | Show runtime status |
| `/help` | Show help |

## Quality Attributes

| Attribute | Target |
|---|---|
| Testability | All logic testable without live credentials (FakeProvider, mocked fetch) |
| Provider Portability | Add new provider in < 200 lines adapter |
| Observable Execution | Every step emits RuntimeEvent; TUI reflects reality |
| Cancellable | Ctrl+C / AbortSignal propagates to provider stream and tools |
| Safe Filesystem | `resolveWithin` on every call; symlink escape rejected |
| Predictable Budgets | LoopLimits enforced; output truncated; wall-clock tracked |
| Recoverable Sessions | SQLite persistence; resume from any completed task |
| Minimal Dependencies | < 20 runtime deps; no framework lock-in |

## Migration Status

| Component | Python | TypeScript | Status |
|---|---|---|---|
| Domain Contracts | ✅ | ✅ | Phase 1 |
| Config Loader | ✅ | ✅ | Phase 1 |
| CLI Bootstrap | ✅ | ✅ | Phase 1 |
| Provider Contracts | ✅ | ✅ | Phase 2 |
| Anthropic Adapter | ✅ | ✅ | Phase 2 |
| OpenAI Adapter | ✅ | ✅ | Phase 2 |
| Google Adapter | ✅ | ✅ | Phase 2 |
| NVIDIA Adapter | ✅ | ✅ | Phase 2 |
| LapisLLM Adapter | ✅ | ✅ | Phase 2 |
| Fake Provider | ✅ | ✅ | Phase 2 |
| Model Catalog | ✅ | ✅ | Phase 2 |
| Tool Registry | ✅ | ✅ | Phase 3 |
| Read/List/Glob/Grep | ✅ | ✅ | Phase 3 |
| Edit/MultiEdit | ✅ | ✅ | Phase 3 |
| Write | ❌ | ✅ | Phase 3 |
| Shell | ✅ | ✅ | Phase 3 |
| Git Status/Diff/Log | ✅ | ✅ | Phase 3 |
| Git Commit/Push | ❌ | ✅ | Phase 3 |
| Permission Policy | ✅ | ✅ | Phase 3 |
| Sandbox (bwrap) | ❌ | ✅ | Phase 3 |
| AgentLoop | ✅ | ✅ | Phase 3 |
| SessionStore (SQLite) | ✅ | ✅ | Phase 3 |
| Context Discovery | ✅ | ✅ | Phase 5 |
| Instruction Loading | ✅ | ✅ | Phase 5 |
| Context Compaction | ❌ | ❌ | Phase 5 |
| TUI (Textual → Ink) | 🟡 Standalone | ✅ | Phase 4 |
| TUI-Runtime Connect | ❌ | ✅ | Phase 4 |
| Slash Commands | 🟡 /provider only | ✅ | Phase 4 |
| Debian Packaging | ✅ | ✅ | Phase 6 |
| APT Repository | ✅ | ✅ | Phase 6 |

---

*This document is updated as the migration progresses. The TypeScript implementation is the source of truth for the application: the Python tree in `src/chad/` remains only as compatibility material until the parity cleanup is completed.*