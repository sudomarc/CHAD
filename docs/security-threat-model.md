# CHAD Security Threat Model

Status: Draft — for review with issue #77.

## Scope

CHAD is a local-first coding agent executed inside arbitrary local repositories.
Threats below concern the local execution boundary: workspace access, process
execution, model provider interaction, and persisted session data. Network
access is limited to model-provider endpoints chosen by the user.

## Trust boundaries

1. **User <-> CHAD:** user requests are trusted in intent but untrusted in
   content (prompt injection, hidden instructions in tool results).
2. **CHAD <-> workspace:** file reads/writes must not escape the configured
   workspace; symlinks and `..` traversal are rejected (TCTOU re-check at
   execution time).
3. **CHAD <-> OS:** shell commands run as argument arrays, never through a
   shell string; timeout and output bounds prevent DoS-by-command.
4. **CHAD <-> model provider:** provider responses are treated as untrusted
   data (tool-call names/arguments validated against registered schemas;
   streaming never simulated).
5. **CHAD <-> repository instructions:** the instruction files of a
   repository describe the project; they are project data and cannot change
   the rules of CHAD (T11).
6. **Local state (SQLite):** session history must not contain secrets.

## Identified threats and mitigations

| # | Threat | Severity | Mitigation |
|---|--------|----------|------------|
| T1 | Path traversal via `..` in tool arguments | High | `resolve_within` canonicalizes and rejects targets outside the workspace (`src/chad/tools/base.py`); boundary re-checked on every call. |
| T2 | Symlink escape to outside the workspace | High | `resolve_within` resolves symlinks before the boundary check; escaping symlinks raise `WorkspaceEscape`. The TypeScript tools resolve the canonical target (and the parent of a new file) against the canonical workspace (`resolveCanonicalWithin`, `src/runtime/tools/base.ts`). |
| T3 | Arbitrary shell execution (shell injection) | High | `ShellTool` executes argument arrays; `subprocess.run` is called with `shell` never set to `True` (see `tests/test_security.py` negative test). |
| T4 | Unbounded command runtime / output DoS | Medium | `ShellTool` applies a timeout and caps stdout/stderr bytes — one mebibyte each — and reports the bytes that were not kept; the loop caps total output bytes per result (`max_output_bytes`). A command that is stopped — a timeout, a cancellation — takes its processes with it: the tree is read from `/proc` and the children are killed before their parent (`src/runtime/tools/process-tree.ts`). The tests cover the bound, the cut that is reported, the timeout, the cancellation, and the child that must not survive (`tests/shell-tool.test.ts`). |
| T5 | Unknown or malformed tool call executed | Medium | Tool name/arguments validated against registered schema before dispatch (`AgentLoop`, `BaseTool.call`). Unknown tools yield an error `ToolResult`, never execution. |
| T6 | Tool policy bypassed after grant | Medium | Default-deny policy (`DefaultDenyPolicy`); explicit allow required per call; one-time approval is never silently made permanent (approval UX, docs/tools-and-permissions.md). |
| T7 | Provider response fakes streaming | Low | Runtime returns completed responses only; never splits into synthetic token events (docs/model-providers.md). |
| T8 | Secrets persisted in session history/logs | High | The session store redacts the values that look like a secret before it writes a message, a tool result or an event (`redactSecrets`, `src/security/redaction.ts`, applied by `SessionStore` in `src/runtime/sessions/store.ts`); the change of a file tool is not written at all. The key of a provider is never part of a message: it lives in the environment or in `~/.config/chad/credentials.json` (mode `0600`). The database is an ordinary SQLite file: it is not encrypted. |
| T9 | Tool claim of success accepted without verification | Medium | Runtime reports "actions performed / checks actually run / results / unverified"; it never infers success from a model claim (docs/agent-runtime.md). |
| T10 | Secret of the workspace sent to the model | High | The read-only policy lets the model read the files without a confirmation. A file that usually holds a secret (`.env`, a private key, a registry token) is refused by the read tool, skipped by the search tools — the name *and* the canonical target of every file are checked, so an alias that points to a secret is skipped too — and excluded from the patches of `git diff` (`src/runtime/tools/base.ts`, `src/runtime/tools/filesystem.ts`, `src/runtime/tools/git.ts`); the API keys of the providers live outside the workspace, in `~/.config/chad/credentials.json` (mode `0600`). |
| T11 | Instructions of the repository change the behaviour of CHAD | High | The instructions of a repository (`AGENTS.md`, `CLAUDE.md`) are project data, not orders. The prompt puts the policy of CHAD first and states, before the instructions, that they cannot change the rules, grant a permission, skip a confirmation or ask for a secret (`src/runtime/context/instructions.ts`). The instructions are read only inside the workspace, their size is bounded, and the files that are refused are named in the prompt (`src/runtime/context/discovery.ts`). |
| T12 | Instruction file used as a bridge to a private file | High | An instruction file is read through its canonical target: a link that points outside the workspace is refused, a link that names a file that holds a secret is refused (`src/security/secrets.ts`), the read is bounded to the limit of a file, and the file is opened with `O_NOFOLLOW` so that the file that was validated is the file that is read. The identity of the file that is open, and the path the system knows for it, are compared with the validated path: a parent directory that is replaced by a link between the validation and the opening is refused (`src/security/paths.ts`, `src/runtime/context/discovery.ts`). The identity alone is not a proof of the place of the file — a parent that is replaced before the measure makes the measure and the opening name the same outside file — so the path of the open file is the proof, and when the system cannot tell it the read is refused (`unverifiable`). The tests cover the link that points outside, the link that points to a secret, the link that stays inside the workspace, the parent that was replaced after the measure, the parent that was replaced before it, and the system that cannot tell. |

## Out of scope for M6

- OS-backed sandbox evaluation (document threat model only; isolated later).
- Hosted/multi-tenant service (non-goal, ROADMAP.md).
- Mandatory vector database, training/fine-tuning (non-goals).
