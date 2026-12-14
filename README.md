# CHAD

CHAD is a local-first, general-purpose software engineering agent designed to work inside arbitrary local repositories. It combines a TypeScript agent runtime, interactive terminal interface, provider-neutral model gateway, repository-aware tools, and explicit security controls.

**Project status:** active development. The TypeScript CLI, provider gateway, runtime, and tools are being implemented and verified. The Ink TUI is still under active integration; documented commands are limited to the behavior present on the default branch.

## Installation

The installation guide is maintained at **[sudomarc.github.io/CHAD](https://sudomarc.github.io/CHAD/)**.

- Debian/Ubuntu: use the signed APT repository on supported `amd64` and `arm64` systems when the site marks it available.
- Direct Debian package: download the versioned, architecture-specific `.deb` linked from the installation site.
- CHAD's production package contains a standalone executable and does not require Python or Bun on the target machine.

Do not add an unsigned APT source or disable APT signature verification.

## Product decisions

- **Application language:** TypeScript/Node.js (accepted by [ADR-0004](docs/adr/0004-typescript-migration.md)).
- **Build and package tooling:** Bun for development and standalone executable builds.
- **Interface:** Ink terminal UI (TUI).
- **Models:** multi-provider, capability-aware gateway.
- **Scope:** general-purpose development work across repositories and technology stacks.
- **Deployment model:** local-first; no mandatory hosted CHAD service.
- **Native code:** Rust only for justified, measured components.

The earlier Python-first architecture in ADR-0001 is historical and was superseded by ADR-0004. The remaining `src/chad/` Python tree and Python tests are legacy compatibility material during cleanup; they are not used by production builds or Debian packages. Python maintenance scripts are retained only for APT repository metadata/signing and installation-site generation.

## Reusable agent skills

- **APT Product Publisher**: [skill instructions](.agents/skills/apt-product-publisher/SKILL.md), [release checklist](.agents/skills/apt-product-publisher/references/apt-release-checklist.md), and [responsive product website template](.agents/skills/apt-product-publisher/assets/product-site-template.html).
- Claude Code discovery mirror: `.claude/skills/apt-product-publisher/`.

Use this workflow when creating a product that should be installable with `sudo apt install <package>`, including native Debian packages, a signed APT repository, CI publication, and its official installation website.

## Product principles

1. The agent must inspect before it changes.
2. Tool execution must be observable, bounded, and permission-aware.
3. Provider capabilities must be explicit rather than assumed.
4. Changes must be reviewable and testable.
5. The runtime must remain independent from the terminal UI and any one model provider.
6. Security and truthful reporting are product requirements.

## Documentation

- [Installation](docs/installation.md)
- [Agent instructions](AGENTS.md)
- [Claude Code instructions](CLAUDE.md)
- [Contributing](CONTRIBUTING.md)
- [Roadmap](ROADMAP.md)
- [Security policy](SECURITY.md)
- [Architecture](docs/architecture.md)
- [TypeScript architecture](docs/architecture-typescript.md)
- [Agent runtime](docs/agent-runtime.md)
- [Model providers](docs/model-providers.md)
- [Tools and permissions](docs/tools-and-permissions.md)
- [Context and memory](docs/context-and-memory.md)
- [Testing strategy](docs/testing.md)

## Quick start

After installation:

```bash
chad --version
chad --help
chad run "Inspecte ce dépôt et résume sa structure"
```

Without an explicit provider configuration, CHAD uses its deterministic fake provider. Configure a provider and its API key before expecting responses from a real model. In the terminal interface, `/provider` opens the list of the providers and asks for the API key of the one you pick; the key is stored outside the repository, in `~/.config/chad/credentials.json` (mode `0600`). See [Installation](docs/installation.md#configuration-dun-fournisseur).

## Development

Requirements: Node.js 22+ and Bun.

```bash
bun install
bun run typecheck
bun run lint
bun run test
bun build --compile --outfile chad src/cli/index.ts
./chad --version
```

The legacy Python compatibility suite is kept temporarily while ADR-0004 parity cleanup is completed. It is not the application runtime or a supported installation method:

```bash
python -m venv .venv
. .venv/bin/activate
python -m pip install -e ".[dev]"
python -m unittest discover -s tests
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before contributing.
