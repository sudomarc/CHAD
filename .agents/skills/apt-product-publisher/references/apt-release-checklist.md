# APT release checklist

Use this checklist with `SKILL.md` before a product release.

## Product and package identity

- [ ] Debian package ID, executable name, display name, canonical version source, homepage, maintainer, suite, component, repository URL, and keyring path are recorded.
- [ ] Package name is valid and consistent in .deb filenames, APT indexes, install command, website, and documentation.
- [ ] Version is identical across binary output, package metadata, release tag, site, and repository index.
- [ ] Pre-release ordering is tested with `dpkg --compare-versions`.

## Binary and .deb

- [ ] Build runs from the product's actual production entry point.
- [ ] Every advertised architecture is a real supported target and has a build/test job.
- [ ] ELF/PE/Mach-O target is inspected as appropriate; Debian Architecture metadata matches.
- [ ] `dpkg-deb --field` metadata and `dpkg-deb --contents` payload are inspected.
- [ ] Runtime dependencies are accurate; no accidental build toolchain or legacy runtime dependency.
- [ ] File locations, executable bits, ownership, config preservation, service units, and maintainer scripts are tested.
- [ ] Clean install, upgrade, remove, and purge (where supported) are tested in disposable environments.

## Signed APT repository

- [ ] Repository tree follows the expected pool/dists layout.
- [ ] One package per advertised architecture and release version exists.
- [ ] `Packages` and `Packages.gz` are generated from those exact .deb files.
- [ ] `Release` includes accurate architectures, components, SHA256 values, and file sizes.
- [ ] `InRelease` and `Release.gpg` signatures verify against the published public key.
- [ ] Private key is not present in the repository, artifacts, website, or CI logs.
- [ ] Source entries use `signed-by=` and a scoped keyring.
- [ ] No insecure APT flags or deprecated global trust mechanisms are used.
- [ ] `apt-cache policy <package>` returns the expected candidate in a clean environment.

## Product website

- [ ] Correct product identity and truthful feature descriptions.
- [ ] Exact repository setup and `sudo apt install <package>` command are documented.
- [ ] Candidate verification, update, removal, verification, and troubleshooting instructions exist.
- [ ] Supported OS versions, architectures, dependencies, and limitations match tested artifacts.
- [ ] Direct downloads point to files that exist and match the release metadata.
- [ ] SEO metadata, accessibility, mobile layout, navigation, copy buttons, and no-JS fallback checked.
- [ ] Licence, security policy, support, and required legal links are real and correct; no identity is invented.
- [ ] No unresolved placeholders or stale versions remain.

## CI and deployment

- [ ] PR runs tests/build/validation without production deploy permissions.
- [ ] Main/release publication builds all targets for one version.
- [ ] Publish job refuses missing or mismatched packages.
- [ ] Site deploy waits for package and repository validation.
- [ ] Signing/deployment secrets are protected and least-privilege.
- [ ] Production deployment was separately verified after the workflow reports success.
- [ ] Rollback path and previous known-good package indexes/artifacts are retained.

## Final report

- [ ] State exactly which checks passed and failed.
- [ ] Distinguish package build, repo generation, site artifact upload, and live deployment.
- [ ] Record remaining unsupported architectures, missing secrets, configuration blockers, and untested paths.
