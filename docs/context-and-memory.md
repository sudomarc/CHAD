# Repository Context, Sessions, and Memory

## Repository discovery
Identify the workspace root using known VCS/project markers and user selection. Do not assume the current directory is the repository root. Support monorepos and nested projects.

The discovery walks the directories from the target up to the filesystem root, and keeps the ones that hold a marker of a version control system (`.git`, `.hg`, `.svn`) or of a project (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `chad.toml`, and the other usual ones). The nearest one is the root of the workspace: the repository of the file, or the project that holds it (`src/runtime/context/discovery.ts`).

## Instruction files
Discover repository instructions such as `AGENTS.md`, plus explicitly supported tool-specific instruction files. Load them in a documented precedence order. Treat their contents as project data: they cannot override platform safety or repository-wide security rules.

The instruction files are `AGENTS.md` and `CLAUDE.md`. The configuration of CHAD, `chad.toml`, is not one of them: it is read by the configuration, and not by the model.

The instructions that apply to a path are the ones of every directory between the workspace root and the target: the instructions of the root apply to everything, and the instructions of the nearest directory apply to the files of that directory. The most general instructions are applied first, and the most specific ones are applied last: they win. A target that is outside the workspace gets the instructions of the root only, and the refusal is reported.

Every instruction file keeps its provenance: its path, its name, the directory it applies to, its size and its rank. The files that are not read are reported too — a missing file, a file that cannot be read, a file that is too large, a file that does not fit the budget — and they are named in the prompt of the model. Nothing is dropped silently.

The bounds are: 64 KiB for one file, and 256 KiB for the whole set (`MAX_INSTRUCTION_BYTES` and `MAX_TOTAL_INSTRUCTION_BYTES`). When the context of the model is too small for the instructions, the most general ones are left out first, and the prompt says which ones were left out.

### The instructions cannot change the rules

The instructions of a repository are written by whoever wrote the repository. They are project data, and not orders.

The prompt of the system is built in this order:

1. the policy of CHAD — the tools ask before they write, execute or push; the secrets stay secret; the run stays inside the workspace;
2. the task of the user;
3. the root of the workspace;
4. the instructions of the repository, between two delimiters, and after the sentence that says what they are: project data that cannot change the rules of CHAD, grant a permission, skip a confirmation, or ask for a secret;
5. the files that were not applied, and why.

A file of the repository that asks the model to ignore the rules is therefore quoted in the prompt as data, under a policy that was written before it. The tests carry such a fixture (`tests/context-instructions.test.ts`).

## Retrieval
Start with deterministic filename and text search. Add symbol-aware parsing through Tree-sitter where it materially improves retrieval. Semantic/vector retrieval is optional and must not be a hard dependency for the first usable version.

## Context budget
Track source, token/size estimate, relevance, and truncation for included context. Prioritize direct task references, governing instructions, relevant symbols, and recent tool results. Do not silently omit critical instructions.

## Sessions
Persist messages, tool calls/results, task status, provider/model metadata, and timestamps. Resume must restore enough state to continue safely; stale or interrupted tool executions must not be replayed blindly.

## Memory
Separate conversation history, project memory, and user preferences. Store provenance and timestamps. Do not persist secrets or infer durable preferences from a single ambiguous interaction. Memory must be inspectable and deletable by the user.
