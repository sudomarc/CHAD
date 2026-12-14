# Claude Code Instructions for CHAD

This file provides workflow guidance for Claude Code and compatible coding agents. The repository-wide policy in `AGENTS.md` remains authoritative.

## Before changing code

- Read `AGENTS.md`, the accepted ADRs (especially `docs/adr/0004-typescript-migration.md`), and the relevant implementation documents.
- Inspect the actual repository state; do not rely on an old plan or assumed directory layout.
- Check the current branch and working tree before making changes.

## Project constraints

- CHAD is a local-first general-purpose coding agent.
- The production application, CLI, orchestration layer, providers, tools, persistence, and TUI are TypeScript/Node.js.
- Bun is the preferred development and standalone-binary toolchain; Node.js 22+ is the supported development baseline.
- Python is limited to repository-maintenance scripts and the temporary legacy compatibility test harness. It is not a production runtime or installation dependency.
- Rust is reserved for measured performance bottlenecks or isolated native capabilities.
- The user interface is a terminal UI; do not introduce a web frontend without an explicit product decision.
- Model providers are interchangeable through a common capability-aware gateway.
- LapisLLM is a first-class provider, not a hard dependency of the runtime.

## Packaging and versioning

- `package.json` is the canonical application version source; `src/cli/version.ts` must match.
- Convert a SemVer prerelease separator to Debian ordering when packaging (for example `0.2.0-dev` becomes `0.2.0~dev`).
- Debian release artifacts must be native standalone TypeScript executables for `amd64` and `arm64`. Validate the ELF machine architecture before packaging.
- The package installs the executable at `/usr/bin/chad`; it must not copy `src/chad/` or depend on Python.
- APT indexes and Release metadata must contain only the architectures actually built and tested. Do not publish i386.

## Implementation discipline

- Keep UI, runtime, provider adapters, tools, context, persistence, and security boundaries separate.
- Prefer narrow interfaces, typed inputs/outputs, deterministic tests, and explicit error handling.
- Never simulate streaming when a provider only returns a completed response.
- Do not assume all models support tool calling, vision, structured output, or streaming.
- Ask for confirmation before destructive or externally visible actions unless a policy explicitly authorizes them.
- Do not add placeholder implementations that report success without performing the operation.

## Verification and reporting

- Run the relevant tests and quality checks, including a real standalone build when packaging changes.
- Inspect the diff and repository status.
- In the final report, distinguish implemented, tested, untested, and deferred work.
- Never claim a command was executed or a behavior verified without evidence.


## Repository skills

- Use `.claude/skills/apt-product-publisher/SKILL.md` for Debian packaging, signed APT repository publication, and product installation website work.
- The canonical portable copy is in `.agents/skills/apt-product-publisher/`. Keep both copies synchronised and inspect the relevant references/assets before using them.
