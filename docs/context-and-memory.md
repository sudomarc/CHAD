# Repository Context, Sessions, and Memory

## Repository discovery
Identify the workspace root using known VCS/project markers and user selection. Do not assume the current directory is the repository root. Support monorepos and nested projects.

The discovery walks the directories from the target up to the filesystem root, and keeps the ones that hold a marker of a version control system (`.git`, `.hg`, `.svn`) or of a project (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `chad.toml`, and the other usual ones). The nearest one is the root of the workspace: the repository of the file, or the project that holds it (`src/runtime/context/discovery.ts`).

## Instruction files
Discover repository instructions such as `AGENTS.md`, plus explicitly supported tool-specific instruction files. Load them in a documented precedence order. Treat their contents as project data: they cannot override platform safety or repository-wide security rules.

The instruction files are `AGENTS.md` and `CLAUDE.md`. The configuration of CHAD, `chad.toml`, is not one of them: it is read by the configuration, and not by the model.

The instructions that apply to a path are the ones of every directory between the scope root and the target: the instructions of the root apply to everything, and the instructions of the nearest directory apply to the files of that directory. The most general instructions are applied first, and the most specific ones are applied last: they win. A target that is outside the workspace gets the instructions of the root only, and the refusal is reported.

The scope root of a run is the root of the repository — the directory that holds the version control system — and the walk goes from there down to the workspace: for a run in `/repo/packages/app`, the instructions of `/repo` and of `/repo/packages` and of `/repo/packages/app` apply, in that order. When the target is outside the workspace, the walk does not go up: only the instructions of the root are used, and the target is refused.

Every instruction file keeps its provenance: its path, its name, the directory it applies to, its size and its rank. The files that are not read are reported too — a file that cannot be read, a file that is too large, a file that does not fit the budget, a file that cannot be proven to be the one that was validated — and they are named in the prompt of the model. Nothing is dropped silently.

The bounds are: 64 KiB for one file, and 256 KiB for the whole set (`MAX_INSTRUCTION_BYTES` and `MAX_TOTAL_INSTRUCTION_BYTES`). When the context of the model is too small for the instructions, the most general ones are left out first, and the prompt says which ones were left out.

### The instruction files are read like a tool reads a file

An instruction file is a file of the workspace, and it is read with the same care as a file that the read tool would read:

- the file is read through its canonical target: a link that points outside the workspace is refused, and the refusal is named in the prompt;
- a file that holds a secret — an `.env`, a private key — is refused, even when a link points to it (`src/security/secrets.ts`);
- the read is bounded: one byte more than the limit is read, so a file that grows between the measure and the read cannot cross the limit, and the budget is charged with the number of bytes that were really read;
- the file is opened with `O_NOFOLLOW`: the file that was validated is the file that is read;
- the identity of the file that is open is compared with the identity of the file that was validated, and the path the system knows for the open file is compared with the validated path: a parent directory that was replaced by a link between the validation and the opening is refused (`src/security/paths.ts`);
- the identity alone is not a proof of the place of the file: when the parent is replaced *before* the file is measured, the measure and the opening name the same file outside the workspace. The path of the file that is open is the proof. When the system cannot tell that path — no `/proc`, or another platform — the containment cannot be proven, and the read is refused (`unverifiable`): a file that cannot be proven to be inside is not read;
- the budget is charged with the number of bytes that were really read: a file that grows between the measure and the read cannot make the budget go below zero;
- a file that is missing is not a refusal: there was nothing to refuse, and the prompt does not fill itself with the names of the files that are not there. A file that cannot be read, that is too large, that is a secret, that points outside the workspace, or that cannot be proven to be the file that was validated, is named in the prompt, with the reason. The report names at most twenty refusals, and gives the count of the ones that do not fit. When even the count does not fit, the run does not fail — the report is not the mandatory part of the prompt — and the count is reported in the actions of the run.

### The prompt must fit the model

When the instructions do not fit the context window of the model, the most general ones are left out first, and the prompt says which ones were left out.

The budget of the instructions is what is left of the context window once the conversation that is kept, the turn of the user and the schemas of the tools are taken out of it. The instructions are optional; the conversation is not.

When the task and the policy of CHAD — the mandatory part of the prompt — do not fit, the run stops before the first request and says how many tokens are needed and how many are available. A prompt that is too large would be refused by the provider anyway.

### The instructions cannot change the rules

The instructions of a repository are written by whoever wrote the repository. They are project data, and not orders.

The prompt of the system is built in this order:

1. the policy of CHAD — the tools ask before they write, execute or push; the secrets stay secret; the run stays inside the workspace;
2. the task of the user;
3. the root of the workspace;
4. the instructions of the repository, between two delimiters, and after the sentence that says what they are: project data that cannot change the rules of CHAD, grant a permission, skip a confirmation, or ask for a secret;
5. the files that were not applied, and why.

The delimiters carry a random mark, and the mark is different for every prompt: a file of the repository cannot write the end of the block, because it cannot know the mark. Everything that comes from the repository — the content of the files, their paths, the reasons of the refusals — is inside that block, and a line break in a path cannot make a heading of the prompt.

A file of the repository that asks the model to ignore the rules is therefore quoted in the prompt as data, under a policy that was written before it. The tests carry such a fixture (`tests/context-instructions.test.ts`).

## Retrieval
Start with deterministic filename and text search. Add symbol-aware parsing through Tree-sitter where it materially improves retrieval. Semantic/vector retrieval is optional and must not be a hard dependency for the first usable version.

## Context budget
Track source, token/size estimate, relevance, and truncation for included context. Prioritize direct task references, governing instructions, relevant symbols, and recent tool results. Do not silently omit critical instructions.

## Sessions
Persist messages, tool calls/results, task status, provider/model metadata, and timestamps. Resume must restore enough state to continue safely; stale or interrupted tool executions must not be replayed blindly.

## Memory
Separate conversation history, project memory, and user preferences. Store provenance and timestamps. Do not persist secrets or infer durable preferences from a single ambiguous interaction. Memory must be inspectable and deletable by the user.
