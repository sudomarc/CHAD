# Clean-Room Functional Analysis of Claude Code

**Source:** Public GitHub repository (https://github.com/anthropics/claude-code), official documentation (https://code.claude.com/docs), CHANGELOG, and publicly observable behaviors.

**Classification:**
- **FAIT** — Directly verifiable from source/docs
- **OBSERVÉ** — Observed behavior in demos/public usage
- **INFÉRENCE** — Reasonable inference from evidence
- **INCONNU** — Internal implementation not documented

---

## A. User Experience

| Capability | Evidence | Classification |
|---|---|---|
| Terminal TUI with transcript, input, status bar | README, CHANGELOG, plugins structure | FAIT |
| Interactive conversation with streaming | CHANGELOG mentions streaming, tool streaming | FAIT |
| Slash commands (`/model`, `/provider`, `/help`, `/compact`, `/rewind`, `/cd`, `/plan`, `/goal`, `/bug`, `/plugin`, `/status`, `/config`, `/login`, `/fast`, `/voice`, `/teleport`, `/code-review`, `/changelog`, `/background`, `/fork`, `/btw`, `/stop`, `/agents`, `/purge`, `/respawn`, `/desktop`, `/mcp`, `/output-style`) | CHANGELOG, plugins README, settings examples | FAIT |
| Keyboard shortcuts (Ctrl+C cancel, Ctrl+Q quit, Ctrl+L clear, Esc cancel, Page Up/Down) | CHANGELOG fixes for key handling | FAIT |
| Fullscreen mode with text selection (Shift-click) | CHANGELOG 2.1.345 | FAIT |
| Session management (create, resume, list, background, fork) | `claude agents`, CHANGELOG background sessions | FAIT |
| Agent view showing active sessions | CHANGELOG agents view improvements | FAIT |
| Multi-platform: terminal, VS Code, web, desktop app | README, CHANGELOG VSCode/Remote Control sections | FAIT |
| Diff display with acceptance/rejection | CHANGELOG fixes for diff handling | FAIT |
| Voice dictation support | CHANGELOG `/voice on` | FAIT |
| Remote control from web/phone | CHANGELOG Remote Control section | FAIT |

---

## B. Agent Runtime

| Capability | Evidence | Classification |
|---|---|---|
| Agent loop: observe/decide/act cycle | Architecture implied by tool calling flow | INFÉRENCE |
| Tool calling with structured schemas | Provider adapters, hooks receive tool_input | FAIT |
| Permission system (ask/allow/deny per tool) | Settings examples, hooks PreToolUse | FAIT |
| Context window management | CHANGELOG compaction, auto-compact, `/compact` | FAIT |
| Context compaction (`/compact`, auto-compact, `/rewind`) | CHANGELOG multiple entries | FAIT |
| Session persistence (SQLite/local files) | CHANGELOG transcript folders, `claude purge` | FAIT |
| Session resume with full history | CHANGELOG resumed conversations | FAIT |
| Subagents (delegated tasks, isolated contexts) | CHANGELOG subagents, worktrees, `/agents` | FAIT |
| Worktree-based isolation for background tasks | CHANGELOG worktree sessions, self-hosted runner | FAIT |
| Cancellation (Ctrl+C, Esc, `/stop`) | CHANGELOG Stop/Esc fixes | FAIT |
| Budget/limits (max turns, tokens, wall clock) | CHANGELOG `maxTurns`, effort levels, `/effort` | FAIT |
| Plan mode for complex tasks | CHANGELOG `/plan`, plan approval | FAIT |
| Goal tracking (`/goal`) | CHANGELOG `/goal clear`, goal tracking | FAIT |
| Auto mode with safety checks | CHANGELOG auto mode, permission-mode auto | FAIT |
| Thinking/effort levels (low/medium/high) | CHANGELOG effort levels, `lockedEffortLevel` | FAIT |
| Prompt caching for cost reduction | CHANGELOG `promptCacheTtl`, cache mentions | FAIT |
| Model switching mid-conversation | CHANGELOG `/model`, gateway model switching | FAIT |

---

## C. Tool System

| Tool | Evidence | Classification |
|---|---|---|
| **Read** — Read files | CHANGELOG Grep/Edit fixes, settings | FAIT |
| **Write** — Create/write files | Implied by Edit/MultiEdit | FAIT |
| **Edit** — String-replace edits | CHANGELOG Edit fixes, CRLF handling | FAIT |
| **MultiEdit** — Multiple edits in one call | CHANGELOG | FAIT |
| **List/Glob** — Directory listing, glob patterns | CHANGELOG, tools in settings | FAIT |
| **Grep/rg** — Content search (ripgrep preferred) | Hook example validates grep→rg | FAIT |
| **Bash** — Shell execution with sandboxing | Settings sandbox, hooks PreToolUse | FAIT |
| **Git** — Status, diff, log, commit, push, worktree | CHANGELOG git workflows, worktrees | FAIT |
| **WebSearch** — Web search | Settings deny WebSearch | FAIT |
| **WebFetch** — Fetch web pages | Settings deny WebFetch | FAIT |
| **Task/Subagent** — Delegate to subagent | CHANGELOG subagents, `/agents` | FAIT |
| **TodoWrite/TodoRead** — Task list management | CHANGELOG (implied by agent workflows) | INFÉRENCE |
| **MCP** — Model Context Protocol servers | Settings MCP, plugins `.mcp.json` | FAIT |
| **NotebookRead/NotebookEdit** — Jupyter support | CHANGELOG Jupyter notebook fixes | FAIT |
| **Image/Document handling** | CHANGELOG images dropped, large files | FAIT |

---

## D. Customization & Extensibility

| Capability | Evidence | Classification |
|---|---|---|
| Project instructions (`CLAUDE.md`, `AGENTS.md`) | CLAUDE.md in repo, CHANGELOG AGENTS.md loading | FAIT |
| Slash commands (`.claude/commands/`) | Plugins structure, CHANGELOG custom commands | FAIT |
| Skills (specialized agents with context fork) | Plugins structure `skills/`, CHANGELOG skills | FAIT |
| Hooks (PreToolUse, PostToolUse, UserPromptSubmit, SessionStart, Stop, Notification, etc.) | Hooks example, settings hooks, CHANGELOG | FAIT |
| MCP servers (stdio, HTTP, SSE) | Plugins `.mcp.json`, settings managed-mcp | FAIT |
| Plugins marketplace (commands, agents, skills, hooks, MCP) | Plugins README, CHANGELOG plugin installs | FAIT |
| Settings hierarchy (managed → user → project → local) | Settings README, managed settings examples | FAIT |
| Permission rules (allow/ask/deny per tool/pattern) | Settings permissions, allowManagedPermissionRulesOnly | FAIT |
| Sandbox configuration (network, filesystem, credentials) | Settings sandbox, CHANGELOG sandbox changes | FAIT |
| Output styles (`/output-style`) | CHANGELOG `/output-style` | FAIT |
| Custom headers for gateway (`customHeadersHelper`) | CHANGELOG 2.1.341 | FAIT |

---

## E. Sessions & Productivity

| Capability | Evidence | Classification |
|---|---|---|
| Session creation (`claude`) | README, CHANGELOG | FAIT |
| Session resume (pick from list) | `claude agents`, CHANGELOG resumed sessions | FAIT |
| Session history/transcript | CHANGELOG transcript folders, `claude purge` | FAIT |
| Checkpoints/rewind (`/rewind`) | CHANGELOG `/rewind` fixes | FAIT |
| Context compaction (`/compact`, auto-compact) | CHANGELOG multiple compaction fixes | FAIT |
| Background sessions (`/background`) | CHANGELOG background sessions, `/agents` | FAIT |
| Forked sessions (`/fork`) | CHANGELOG `/fork`, side chats | FAIT |
| Side questions (`/btw`) | CHANGELOG `/btw` | FAIT |
| Git integration (PR creation, code review) | CHANGELOG `/code-review`, GitHub workflows | FAIT |
| Non-interactive mode (`claude -p`) | CHANGELOG `claude -p` fixes | FAIT |
| Scheduled tasks | CHANGELOG scheduled tasks, cloud sessions | FAIT |
| Worktree management | CHANGELOG worktrees, self-hosted runner | FAIT |
| Session groups (VS Code) | CHANGELOG session groups | FAIT |
| Automatic session titles | CHANGELOG automatic session titles | FAIT |

---

## F. Security & Permissions

| Capability | Evidence | Classification |
|---|---|---|
| Permission modes (default, acceptEdits, auto, bypassPermissions) | Settings, CHANGELOG permission-mode | FAIT |
| Granular tool permissions (allow/ask/deny) | Settings permissions | FAIT |
| Sandbox for Bash (bwrap Linux, sandbox-exec macOS) | Settings sandbox, CHANGELOG sandbox details | FAIT |
| Network allowlist (domains, Unix sockets, proxies) | Settings sandbox.network | FAIT |
| Credential protection (SSH, AWS, cloud keys) | CHANGELOG sandbox credentials, managed settings | FAIT |
| Path traversal prevention | Hooks validate paths, sandbox filesystem | FAIT |
| Hook validation (PreToolUse can block/modify) | Hooks example exit code 2 blocks | FAIT |
| Egress firewall for CI (GitHub Actions) | CLAUDE.md workflow hardening | FAIT |
| Auto mode safety review | CHANGELOG auto mode safety check | FAIT |
| Managed settings enforcement (allowManagedPermissionRulesOnly, allowManagedHooksOnly) | Settings examples | FAIT |
| Strict marketplace control (strictKnownMarketplaces) | Settings examples | FAIT |
| Secret redaction in logs/OTel | CHANGELOG OTEL, `claude mcp get` hides secrets | FAIT |

---

## Summary: Key Architectural Patterns Observed

1. **TypeScript/Node.js runtime** — Built on Node.js, distributed via npm, uses Textual-like TUI (Ink/React-based)
2. **Provider-neutral gateway** — Supports Anthropic, Bedrock, Vertex, Foundry, custom gateways
3. **Local-first with cloud sync optional** — Sessions stored locally, cloud for multi-device
4. **Event-driven hook system** — JSON stdin/stdout for hooks, exit codes control flow
5. **Sandbox-as-default for dangerous tools** — Bash runs in sandbox unless configured otherwise
6. **Worktree-based isolation** — Background tasks use git worktrees
7. **Settings as JSON with hierarchy** — Managed > User > Project > Local precedence
8. **MCP for external tools** — Standard protocol for tool servers
9. **Plugin system for extensibility** — Commands, agents, skills, hooks, MCP bundled
10. **Structured logging/telemetry (OTel)** — OpenTelemetry integration for observability