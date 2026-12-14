---
name: apt-product-publisher
description: Design, build, test, and publish a Linux application as signed Debian packages and a secure APT repository, then create its official installation website. Use when asked to make a product installable with sudo apt install, create .deb or APT releases, or build/update a package installation website.
---

# APT Product Publisher

Use this skill to turn an existing software product into a properly packaged, verifiable Linux product that users can install and update with:

```bash
sudo apt install <package-name>
```

The correct command is `sudo apt install <package-name>`; `sudo apt <package-name>` is not a valid installation command. A package is not discoverable by APT until its repository has been configured and its indexes refreshed.

This workflow is **product-agnostic**. Do not assume the product uses CHAD's stack, repository layout, website, release process, or supported architectures.

## Required outcome

Deliver all applicable parts as one coherent release system:

1. A real Debian package for each supported architecture.
2. A signed APT repository with accurate package indexes and release metadata.
3. A product website with installation instructions, downloads, update/uninstall guidance, support information, and truthful compatibility details.
4. CI that builds and validates packages on pull requests but publishes only from an authorised release path.
5. Repeatable tests proving that the package contains the intended application and installs through APT.

Do not claim the user can run `sudo apt install <package-name>` until the repository is live, signed, indexed, and actually exposes a candidate package for the user's architecture.

## 1. Inspect before changing

Read the repository's `AGENTS.md`, applicable `CLAUDE.md`, contribution guide, architecture decisions, release docs, existing workflows, package manifests, install scripts, tests, and website.

Inspect:

- Product identity, actual entry point, runtime, build system, and current version source.
- Whether the app is a CLI, daemon, desktop app, library, or a combination.
- Existing package names, release tags, repository URLs, signing keys, download hosting, service units, shell completions, assets, configuration and data directories.
- Current Git branch, recent commits, clean/dirty status, existing APT configuration, and website deployment target.
- Existing platform support evidence. Do not infer support from source-code portability alone.

Preserve accepted architecture decisions. Reuse working repository infrastructure where appropriate, but do not reuse helpers hard-coded for another product without adapting and testing them.

If information is missing, use repository evidence first. Do not invent a publisher identity, domain, contact address, legal entity, key fingerprint, version, package availability, supported architecture, or production secret. Ask one concise question only when a missing fact blocks a correct release.

## 2. Define package identity and support

Record these values before packaging:

| Value | Requirement |
|---|---|
| Display name | Product name shown on the website |
| Debian package name | Lowercase package identifier, e.g. `my-product` |
| CLI/binary name | Actual executable name users run |
| Version | Read from one canonical project version source |
| Homepage | Real, owned product website |
| Repository base URL | HTTPS URL controlled by the publisher |
| Suite/component | Deliberate APT distribution and component |
| Architectures | Only binaries built and tested for those architectures |
| Maintainer | Real maintained contact, not a fabricated placeholder |
| Signing key | Dedicated release key, stored outside source control |

Keep package name, command name, binary filename, and display name distinct when they differ. Use the Debian package identifier in `apt install`; use the executable identifier after installation.

Build a support matrix. Common Debian architecture identifiers include `amd64`, `arm64`, `armhf`, `i386`, and `riscv64`, but only list architectures actually supported by the product's compiler/runtime and validated in CI. For example, Bun's standalone Linux targets cover x64 and ARM64, not i386. Never label a binary or package as an architecture it is not.

Use native runners or a verified cross-compilation toolchain. Prefer native build-and-smoke-test runners for each architecture when practical. A successful cross-compile alone does not prove the executable runs on that architecture.

## 3. Build a proper Debian package

Use the product's real production build. Do not package source files from an obsolete runtime or development environment.

### Package metadata

Create a valid Debian control file with at least:

- `Package`: the Debian package identifier.
- `Version`: a valid Debian version derived from the canonical release version.
- `Section`, `Priority`, `Maintainer`, `Description`, and `Homepage`.
- `Architecture`: the exact target architecture, or `all` only for genuinely architecture-independent content.
- `Depends`: only runtime libraries/tools truly required by the installed product.

Do not copy development dependencies into the runtime package. Do not depend on a build tool (Bun, Rust, Python, Node, etc.) when the distributed executable is genuinely self-contained. Conversely, declare real shared-library/runtime dependencies; do not assume that a binary is static.

For native applications, install files using Debian filesystem conventions, such as:

- Executables: `/usr/bin/<command>`.
- Private application data: `/usr/lib/<package>/` or `/usr/share/<package>/`, as appropriate.
- Default configuration: `/etc/<package>/`.
- Mutable state: `/var/lib/<package>/` or `/var/cache/<package>/`, as appropriate.
- Documentation: `/usr/share/doc/<package>/`.
- System services: `/lib/systemd/system/` or the distribution's current packaged-unit convention.

Only install directories and resources the product actually needs. Follow Debian policy for ownership, permissions, config files, services, desktop integration, and maintainer scripts.

### Version ordering

Use a single canonical version source and reject drift between the binary, package metadata, release tag, and website.

For SemVer pre-releases, map the prerelease separator to Debian's ordering convention. For example, `0.2.0-dev` should become `0.2.0~dev`, which sorts before the final `0.2.0`. Do not perform this substitution through unsafe shell expansion: Bash can expand an unquoted tilde in some contexts. Construct the Debian version explicitly and test it using `dpkg --compare-versions`.

### Maintainer scripts

Avoid maintainer scripts when standard package metadata is enough. If `preinst`, `postinst`, `prerm`, or `postrm` is required:

- Keep it short, idempotent, non-interactive, and failure-aware.
- Handle install, upgrade, removal, and purge states correctly.
- Never download or execute remote scripts during installation.
- Never embed credentials or contact a model/service during package installation.
- Never overwrite user data or configuration without a documented migration and backup strategy.
- Do not enable or restart a service unexpectedly unless this is normal, documented Debian package behavior and the user's intent is clear.
- Validate scripts in a clean Debian/Ubuntu environment.

Do not run `sudo` in package build scripts. Build packages in CI or an isolated build environment.

## 4. Build a signed APT repository

A direct `.deb` download and an APT repository are different deliverables. APT installation requires a reachable repository with valid, signed metadata and an index entry for the correct architecture.

Use a conventional repository layout:

```text
apt/
├── KEY.asc
├── pool/main/<initial>/<package>/
│   ├── <package>_<version>_amd64.deb
│   └── <package>_<version>_arm64.deb
└── dists/<suite>/
    ├── InRelease
    ├── Release
    ├── Release.gpg
    └── <component>/
        ├── binary-amd64/Packages
        ├── binary-amd64/Packages.gz
        ├── binary-arm64/Packages
        └── binary-arm64/Packages.gz
```

Generate package indexes from the actual `.deb` artifacts (for example with `dpkg-scanpackages`). The `Release` file must accurately list the suite, component, architectures, and cryptographic hashes/sizes for every published index. Sign the Release metadata and produce both `InRelease` (clearsigned) and `Release.gpg` (detached signature). Verify both signatures after generation.

### Signing-key requirements

- Generate/use a dedicated APT signing key; keep the private key outside Git and outside public build artifacts.
- Store signing material in protected CI secrets or a dedicated signing service/HSM. Do not echo the secret into logs.
- Publish the public key and its full fingerprint through a trustworthy channel. Document key rotation and expiry.
- Use a per-repository keyring with `signed-by=`; never disable APT authentication.
- Never use `trusted=yes`, `allow-insecure=yes`, `--allow-unauthenticated`, or deprecated global `apt-key` workflows to make installation appear successful.

If signing credentials are not configured, the workflow may publish verified direct `.deb` files and a site that clearly says APT setup is not enabled. It must not create a fake "signed" state or publish unsigned indexes as though they were trusted.

### APT source entry

The website and docs should provide a source entry scoped to the product's keyring and supported architectures, for example:

```text
deb [arch=<supported-arch-list> signed-by=/etc/apt/keyrings/<package>-archive-keyring.gpg] <https-repository-url> <suite> <component>
```

Use the current Debian/Ubuntu recommended keyring path and `signed-by` option. Choose the path consistently in the instructions and scripts.

## 5. Create the product website

Create or update the actual product website; do not ship an unmodified template or a generic "AI generated" landing page.

Use `assets/product-site-template.html` as a starting point when helpful. Replace every placeholder with verified product data and adapt its copy, visual identity, accessibility, and features to the actual app.

### Required website content

1. **Product identity:** name, plain-language value proposition, real features, product status, and source/release links.
2. **Primary install path:** architecture check, trusted key import, signed APT source configuration, `sudo apt update`, `apt-cache policy <package>`, then `sudo apt install <package>`.
3. **Post-install verification:** actual command such as `<binary> --version` or `<binary> --help`.
4. **Updates and removal:** correct commands for `apt update`, `apt upgrade <package>`, and `apt remove <package>`; explain purge only if relevant.
5. **Compatibility:** real OS versions, architectures, CPU requirements, runtime/shared library dependencies, and known limitations.
6. **Fallback:** direct `.deb` links only when those exact files exist and have been validated. Explain that installing a local `.deb` does not configure the APT repository.
7. **Troubleshooting:** no candidate package, wrong architecture, expired/unknown signing key, missing dependency, network/DNS issue, and how to inspect logs.
8. **Trust and support:** source repository, release history/changelog, security contact/policy, licence, and real support/contact links.
9. **Legal footer:** include the publisher/legal entity and privacy, terms, cookie, or legal-notice pages when applicable and when verified. Never invent a registered company, address, registration number, legal policy, or contact detail.

### Website quality

- Responsive from small mobile to large desktop.
- Semantic HTML, keyboard-accessible navigation, visible focus states, adequate contrast, descriptive link text, and copyable commands with a non-JavaScript fallback.
- Product-specific visual direction and real product screenshots where they exist. Avoid fake testimonials, fake usage numbers, invented reviews, and decorative badges that imply unverified security or support.
- Useful page title, description, canonical URL, Open Graph metadata, favicon, and sitemap/robots files where appropriate.
- All visible release/version/support claims must be data-backed. Do not hard-code an availability badge that can drift from CI.
- Explain that `sudo apt install <package>` only works after adding the repository and updating indexes, unless the package is already available in configured system repositories.

Keep installation commands safe to copy. Prefer separate, clearly labelled steps over one opaque shell pipeline. Show exactly which commands require administrative privileges. Never ask users to paste API tokens or private signing keys into a public web form.

## 6. Automate builds and publication safely

Use CI to make releases repeatable:

1. **Pull requests:** run tests, type checks, lint, build each target, inspect packages, render the site, and validate repository metadata. Upload temporary artifacts for review if useful. Do not deploy production Pages or replace the live APT repository from a pull request.
2. **Authorised main/release event:** build packages for each supported architecture, validate version and architecture, create the signed APT repository, render the site from the same release metadata, then deploy through the configured Pages/hosting environment.
3. **Release consistency:** publish only when all required architecture packages and metadata exist for the same version. Never mix files from different builds/releases.
4. **Concurrency and rollback:** avoid overlapping deployments that can publish stale artifacts. Keep the previous known-good release available and document rollback.
5. **Secrets:** grant minimal workflow permissions; use protected environments for publishing; never use `pull_request_target` to execute untrusted PR code with write secrets.

Do not assume GitHub Pages, a domain, repository secrets, or a signing key are configured. Verify actual settings/CI outputs where available. Do not claim public deployment solely because the build artifact exists.

## 7. Validate the whole user journey

Run appropriate tests for every supported architecture. At minimum:

### Inspect each package

```bash
dpkg-deb --field <package.deb> Package Version Architecture Depends
dpkg-deb --contents <package.deb>
```

Confirm the expected package name, version, architecture, dependencies, installed executable path, file permissions, and absence of source/dev files or an unintended legacy runtime.

### Validate versions

```bash
dpkg --compare-versions '0.2.0~dev' lt '0.2.0'
```

Adapt the values to the actual product. Test upgrade ordering across prerelease and stable versions.

### Validate APT metadata and signatures

- Verify the GPG signature on `InRelease` and `Release.gpg`.
- Check `Release` hashes and sizes against the published `Packages` files.
- Confirm each architecture index contains only packages with matching `Architecture` values.
- Confirm no unsupported architecture is advertised.
- Confirm APT can fetch the signed index and that `apt-cache policy <package>` shows the expected candidate version.

### Validate install/update/remove

In clean Debian/Ubuntu VMs or containers for each target architecture:

1. Configure the repository using only its scoped keyring.
2. Run `sudo apt update`.
3. Verify the candidate with `apt-cache policy <package>`.
4. Install and run the application.
5. Upgrade from the previous version and preserve user configuration/data.
6. Remove and, separately, purge where supported.
7. Confirm service, desktop, and data cleanup behavior is correct.

Do not test destructive package operations on the user's production machine. Use isolated environments and synthetic data.

### Validate the website

Render the final page from the exact release artifacts. Check:

- No unresolved placeholders or template variables.
- Every link and download URL resolves to an existing artifact or a known page.
- The install package name, version, architecture, repository URL, keyring path, and supported OS claims match CI output.
- The direct package links match real files.
- Mobile layout, keyboard access, copy buttons, and JS-disabled instructions remain usable.

## 8. Report honestly

Finish with:

- Product/package/CLI identifiers and the exact install command.
- Supported architectures and operating systems, with evidence.
- Package names and versions actually built and inspected.
- APT index/signature verification results.
- Website URL and deploy result, distinguished from a local preview or uploaded artifact.
- CI jobs and test commands actually run.
- Any secrets, domain/DNS settings, legal details, or production access still missing.
- Known limitations and unverified installation paths.

Never say "published", "live", "signed", "installable", or "supported" without checking the corresponding real outcome.

## Examples

Use this skill for requests such as:

- "Make my CLI installable with `sudo apt install mytool`."
- "Create a Debian package and a signed APT repository for this app."
- "Build an Ubuntu download/installation website for my product."
- "Add amd64 and arm64 packages and publish versioned downloads."
- "Fix the APT repository so users can install and upgrade the app safely."
