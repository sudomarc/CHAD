# Comparison Table: Claude Code vs CHAD (Current)

| Capacité | Claude Code : preuve publique | CHAD actuel | Écart | Priorité |
|---|---|---|---|---|
| **A. Expérience utilisateur** | | | | |
| Terminal TUI interactif | FAIT (README, demo.gif, Textual-like) | Partiellement implémenté (Textual TUI shell standalone, pas connecté au runtime) | TUI existe mais non connecté au runtime agentique | **HAUTE** |
| Conversation interactive avec streaming | FAIT (CHANGELOG streaming, tool streaming) | Absent (fake provider seulement, pas de vrai streaming) | Streaming manquant, runtime non connecté au TUI | **HAUTE** |
| Saisie/édition prompts (historique, navigation) | FAIT (CHANGELOG fullscreen, selection) | Partiellement (Input widget basique) | Pas d'historique, pas de navigation, pas d'édition multi-ligne | **MOYENNE** |
| Affichage actions agent (tool calls, results) | FAIT (transcript shows tool calls) | Absent (standalone mode echo seulement) | Pas d'affichage tool calls/results dans TUI | **HAUTE** |
| Indicateurs activité/progression | FAIT (status bar, working indicator) | Partiellement (StatusBar widget existe) | Non connecté aux événements runtime | **MOYENNE** |
| Gestion erreurs (affichage, récupération) | FAIT (CHANGELOG error handling) | Partiellement (loop gère erreurs, pas d'affichage TUI) | Erreurs runtime non propagées vers TUI | **MOYENNE** |
| Interruption opération (Ctrl+C, Esc, /stop) | FAIT (CHANGELOG Stop/Esc fixes) | Partiellement (TUI a Ctrl+C cancel, loop a cancel()) | TUI cancel non connecté à loop.cancel() | **HAUTE** |
| Reprise conversation (sessions) | FAIT (claude agents, resume) | Partiellement (SQLite SessionStore existe) | Session resume non implémenté dans CLI/TUI | **HAUTE** |
| Commandes slash (/provider, /model, /compact, /help, etc.) | FAIT (nombreuses commandes documentées) | Partiellement (/provider, /help seulement) | Manque: /model, /compact, /rewind, /cd, /plan, /goal, /bug, /plugin, /status, /config, /login, /fast, /voice, /teleport, /code-review, /changelog, /background, /fork, /btw, /stop, /agents, /purge, /respawn, /desktop, /mcp, /output-style | **MOYENNE** |
| Navigation raccourcis clavier | FAIT (Ctrl+C, Ctrl+Q, Ctrl+L, Esc, Page Up/Down, Shift-click) | Partiellement (Ctrl+C, Ctrl+Q, Ctrl+L bindings) | Manque: Esc, Page Up/Down, Shift-click selection | **FAIBLE** |
| Affichage modifications (diff) | FAIT (CHANGELOG diff handling) | Absent | Pas de diff view dans TUI | **MOYENNE** |
| Mode fullscreen avec sélection texte | FAIT (CHANGELOG 2.1.345) | Absent | Textual supporte mais non implémenté | **FAIBLE** |
| **B. Agent Runtime** | | | | |
| Boucle agentique observe/decide/act | INFÉRENCE (architecture tool calling) | Implémenté (AgentLoop dans runtime/loop.py) | Existe, testé, fonctionnel | **FAIT** |
| Appel d'outils (tool calling) | FAIT (provider adapters, hooks) | Implémenté (ToolRegistry, schemas, execution) | Existe, validé par tests | **FAIT** |
| Gestion contexte (fenêtre, compaction) | FAIT (CHANGELOG /compact, auto-compact) | Partiellement (LoopLimits max_output_bytes) | Pas de compaction contexte, pas de résumé | **HAUTE** |
| Gestion sessions (création, reprise, historique) | FAIT (sqlite/local files, resume) | Partiellement (SessionStore SQLite existe) | Reprise session non connectée CLI/TUI | **HAUTE** |
| Limites exécution (tours, tokens, temps) | FAIT (maxTurns, effort, budgets) | Implémenté (LoopLimits: iterations, requests, tool_calls, wall_clock, output_bytes) | Existe, mais pas d'effort levels | **MOYENNE** |
| Gestion erreurs (provider, tool, network) | FAIT (CHANGELOG error handling) | Implémenté (provider errors, tool errors, loop les capture) | Existe, bien géré | **FAIT** |
| Annulation (cancel) | FAIT (Stop, Esc, /stop) | Implémenté (AgentLoop.cancel(), TUI action_cancel) | TUI→runtime connecté mais non testé end-to-end | **MOYENNE** |
| Reprise après interruption | FAIT (resumed conversations) | Absent | Session resume non implémenté | **HAUTE** |
| Compaction contexte (/compact, auto-compact, /rewind) | FAIT (CHANGELOG multiple) | Absent | Manquant complètement | **HAUTE** |
| Sous-agents (délégation, contextes isolés) | FAIT (subagents, worktrees, /agents) | Absent | Architecture pas prévue | **MOYENNE** |
| Worktrees isolation tâches background | FAIT (CHANGELOG worktrees) | Absent | Pas de support git worktree | **FAIBLE** |
| Mode plan (/plan) pour tâches complexes | FAIT (CHANGELOG plan mode) | Absent | Pas de mode planification | **MOYENNE** |
| Suivi objectifs (/goal) | FAIT (CHANGELOG goal tracking) | Absent | Pas de goal tracking | **FAIBLE** |
| Mode auto avec vérifications sécurité | FAIT (permission-mode auto, safety review) | Absent | Pas de mode auto, pas de safety review | **MOYENNE** |
| Niveaux effort (low/medium/high) | FAIT (effort levels, lockedEffortLevel) | Absent | Pas de concept d'effort | **FAIBLE** |
| Cache prompts pour réduction coûts | FAIT (promptCacheTtl) | Absent | Pas de cache prompts | **FAIBLE** |
| Changement modèle mid-conversation | FAIT (/model, gateway switching) | Partiellement (config model, /provider save) | Pas de changement mid-session | **MOYENNE** |
| **C. Système d'outils** | | | | |
| Lecture fichiers (Read) | FAIT | Implémenté (ReadTool) | Existe, testé | **FAIT** |
| Écriture/édition fichiers (Write, Edit, MultiEdit) | FAIT | Partiellement (EditTool existe, WriteTool manquant) | WriteTool et MultiEditTool manquants | **HAUTE** |
| Recherche contenu (Grep/rg) | FAIT (rg preferred) | Implémenté (GrepTool) | Existe, mais pas de rg integration | **MOYENNE** |
| Recherche fichiers (Glob/List) | FAIT | Implémenté (GlobTool, ListTool) | Existe, testé | **FAIT** |
| Exécution commandes (Bash) | FAIT (avec sandbox) | Implémenté (ShellTool) | Existe, mais pas de sandbox | **HAUTE** |
| Git (status, diff, log, commit, push, worktree) | FAIT | Partiellement (GitStatusTool, GitDiffTool, GitLogTool) | Manque: commit, push, worktree | **MOYENNE** |
| Recherche web (WebSearch) | FAIT | Absent | Pas d'outil web search | **FAIBLE** |
| Fetch web (WebFetch) | FAIT | Absent | Pas d'outil web fetch | **FAIBLE** |
| Sous-agents (Task tool) | FAIT | Absent | Pas de délégation sous-agents | **MOYENNE** |
| Gestion tâches (TodoWrite/TodoRead) | INFÉRENCE | Absent | Pas de todo list tool | **FAIBLE** |
| MCP (Model Context Protocol) | FAIT (settings, plugins .mcp.json) | Absent | Pas de support MCP | **MOYENNE** |
| Notebooks Jupyter | FAIT (CHANGELOG) | Absent | Pas de support notebooks | **FAIBLE** |
| Gestion images/documents | FAIT | Absent | Pas de support multimodal | **FAIBLE** |
| **D. Personnalisation/Extensibilité** | | | | |
| Instructions projet (CLAUDE.md, AGENTS.md) | FAIT (CHANGELOG AGENTS.md loading) | Partiellement (discovery.py charge AGENTS.md, CLAUDE.md) | Chargé mais pas utilisé par runtime | **MOYENNE** |
| Commandes slash personnalisées (.claude/commands) | FAIT (plugins structure) | Absent | Pas de système commands | **MOYENNE** |
| Skills (agents spécialisés, context fork) | FAIT (plugins skills/) | Absent | Pas de skills | **MOYENNE** |
| Hooks (PreToolUse, PostToolUse, UserPromptSubmit, SessionStart, Stop, etc.) | FAIT (hooks example, settings) | Absent | Pas de système hooks | **MOYENNE** |
| Serveurs MCP (stdio, HTTP, SSE) | FAIT (settings managed-mcp) | Absent | Pas de MCP | **MOYENNE** |
| Plugins marketplace | FAIT (plugins README, marketplace) | Absent | Pas de plugin system | **FAIBLE** |
| Hiérarchie settings (managed > user > project > local) | FAIT (settings README) | Partiellement (chad.toml discovery, pas de hiérarchie) | Pas de managed/user/project/local | **MOYENNE** |
| Règles permissions granulaires (allow/ask/deny) | FAIT (settings permissions) | Partiellement (ReadOnlyPolicy, DefaultDenyPolicy) | Pas de règles par outil/pattern | **HAUTE** |
| Configuration sandbox (réseau, fs, credentials) | FAIT (settings sandbox) | Absent | Pas de sandbox | **HAUTE** |
| Output styles | FAIT (/output-style) | Absent | Pas de styles sortie | **FAIBLE** |
| Headers custom pour gateway | FAIT (customHeadersHelper) | Absent | Pas de custom headers | **FAIBLE** |
| **E. Sessions et Productivité** | | | | |
| Création session (claude) | FAIT | Partiellement (chad tui, chad run) | Pas de session persistante par défaut | **HAUTE** |
| Reprise session (liste, sélection) | FAIT (claude agents) | Partiellement (SessionStore.list_sessions) | Pas d'UI pour reprise | **HAUTE** |
| Historique/transcript sessions | FAIT (transcript folders) | Partiellement (SessionStore events/messages) | Pas d'affichage transcript | **MOYENNE** |
| Checkpoints/rewind (/rewind) | FAIT | Absent | Manquant | **MOYENNE** |
| Compaction contexte (/compact, auto-compact) | FAIT | Absent | Manquant | **HAUTE** |
| Sessions background (/background) | FAIT | Absent | Manquant | **FAIBLE** |
| Sessions forkées (/fork) | FAIT | Absent | Manquant | **FAIBLE** |
| Questions latérales (/btw) | FAIT | Absent | Manquant | **FAIBLE** |
| Intégration Git (PR, code review) | FAIT (/code-review, workflows) | Partiellement (Git tools) | Pas de PR creation, pas de code review | **MOYENNE** |
| Mode non-interactif (claude -p) | FAIT | Partiellement (chad run) | chad run existe mais pas de -p JSON output | **MOYENNE** |
| Tâches planifiées | FAIT (cloud scheduled tasks) | Absent | Pas de scheduler | **FAIBLE** |
| Gestion worktrees | FAIT | Absent | Pas de worktree management | **FAIBLE** |
| Groupes sessions (VS Code) | FAIT | Absent | N/A (pas VS Code) | **N/A** |
| Titres sessions auto | FAIT | Absent | Manquant | **FAIBLE** |
| **F. Sécurité et Permissions** | | | | |
| Modes permission (default, acceptEdits, auto, bypass) | FAIT | Absent | Un seul mode (ReadOnlyPolicy/DefaultDenyPolicy) | **HAUTE** |
| Permissions granulaires par outil/pattern | FAIT | Partiellement (policy per tool name) | Pas de patterns, pas de ask/allow/deny config | **HAUTE** |
| Sandbox Bash (bwrap Linux, sandbox-exec macOS) | FAIT | Absent | ShellTool s'exécute sans sandbox | **HAUTE** |
| Allowlist réseau (domains, sockets, proxies) | FAIT | Absent | Pas de network control | **MOYENNE** |
| Protection credentials (SSH, AWS, cloud keys) | FAIT | Partiellement (redaction patterns) | Pas de sandbox credentials | **MOYENNE** |
| Prévention path traversal | FAIT (hooks, sandbox) | Implémenté (resolve_within, WorkspaceEscape) | Existe, bien testé | **FAIT** |
| Validation hooks (PreToolUse block/modify) | FAIT (exit code 2 blocks) | Absent | Pas de hooks | **MOYENNE** |
| Firewall egress pour CI | FAIT (CLAUDE.md workflow hardening) | Absent | Pas de CI hardening | **FAIBLE** |
| Mode auto safety review | FAIT | Absent | Pas de safety review | **MOYENNE** |
| Settings gérés (allowManagedPermissionRulesOnly, allowManagedHooksOnly) | FAIT | Absent | Pas de managed settings | **FAIBLE** |
| Contrôle marketplaces strict | FAIT | Absent | N/A | **N/A** |
| Redaction secrets logs/OTel | FAIT | Partiellement (redaction.py patterns) | Pas d'OTel integration | **MOYENNE** |

---

## Légende

- **FAIT** : Fonctionnalité implémentée et testée
- **Partiellement implémenté** : Base existe mais incomplète ou non connectée
- **Absent** : Non implémenté
- **Non vérifiable** : Pas assez d'infos publiques

## Priorités pour CHAD

**HAUTE** (Bloquantes pour parité fonctionnelle minimale) :
1. Connecter TUI au runtime agentique (streaming, tool calls display, cancellation)
2. Implémenter WriteTool, MultiEditTool
3. Sandbox pour ShellTool (bwrap/sandbox-exec)
4. Système permissions granulaire (allow/ask/deny config-driven)
5. Compaction contexte (/compact, auto-compact)
6. Reprise sessions (CLI + TUI)
7. Persistance sessions end-to-end

**MOYENNE** (Importantes pour UX développeur) :
1. Commandes slash étendues (/model, /compact, /rewind, /cd, /plan, /goal, /bug, /status, /config, /code-review)
2. Git tools complets (commit, push, worktree)
3. Support MCP
4. Hooks system
5. Settings hiérarchiques
6. Mode non-interactif JSON output
7. Redaction secrets + OTel

**FAIBLE** (Nice-to-have, parité avancée) :
1. Subagents / Task tool
2. WebSearch/WebFetch
3. Skills/Plugins marketplace
4. Multi-modal (images, notebooks)
5. Voice dictation
6. Remote control / web UI
7. Effort levels / prompt caching