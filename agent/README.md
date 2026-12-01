# Codex integration — MCP-first

This folder contains a portable implementation-review skill, generic AGENTS.md rules and optional executable hooks. It contains no local user configuration, credentials or runtime review data.

## Install / update

1. Install ReviewMaster with Node >=22, Git and npm ci; read ../MCP-CONTRACT.md and ../MCP-AGENT-HANDOFF.md. Use a disposable Git worktree, private artifact directory outside all worktrees, and separate local data dir for initial tests.
2. Back up existing rules, skill and Codex configuration. Copy the complete implementation-review directory (including all script dependencies) to the active skills directory, commonly ~/.agents/skills/implementation-review. Merge AGENTS.example.md into applicable AGENTS.md, preserving other instructions. Do not mix individual helper versions.
3. Merge ../examples/codex-mcp.toml into the actual Codex config; replace placeholder Node and application paths, retain env_vars forwarding. Do not overwrite unrelated sections or put secrets or static run IDs in TOML. Set AGENT_REVIEW_APP_DIR for explicit legacy CLI compatibility. Restart Codex to reload configuration. Verify codex mcp list and actual health tool.
4. Launch Codex with trusted REVIEWMASTER_WORKSPACE (canonical exact Git root), REVIEWMASTER_ARTIFACT_DIR (existing private directory outside worktree), AGENT_REVIEW_DATA_DIR (outside worktree), REVIEWMASTER_SESSION_ID (unique task ID), REVIEWMASTER_TASK_ID if known, REVIEWMASTER_REVIEW_REQUIRED=1 for required tasks and REVIEWMASTER_INTEGRATION_MODE=mcp. The launch context is task-scoped; use a fresh process for a different task or workspace. For read-only/exempt work omit review-required. Do not invent Codex thread/turn IDs. Use operator-provided REVIEWMASTER_URL/token for LAN when needed. The MCP and hook processes must inherit the same relevant identity; setting variables in a child shell does not change an already running MCP. Make artifact permissions available to the authorized filesystem tools without bypassing sandbox.
5. Optionally merge hooks/hooks.example.json into existing hooks config, substituting absolute paths for Node and the application's hook.mjs. See HOOKS.md. Keep warning mode. Existing local hooks are not accessible from this repo; reconcile them on the actual device to avoid duplicate checks.
6. Run node --test agent/hooks/policy.test.mjs and npm test from the application root. In a disposable, authorized real Codex session test baseline, prepare/verify/publish, hook checks, human submission and exact resume. Only after real E2E succeeds should the operator switch idle Bridge integrationMode to mcp with its existing private artifactDir. Legacy CLI mode remains explicit, not an automatic fallback.

## Files

- AGENTS.example.md: generic routing/quality rules.
- implementation-review/SKILL.md: MCP-first method and boundaries.
- references/workflow.md: semantic tool sequence and error handling.
- references/baseline.md, contract.md, analysis.md: unchanged document formats, traceability and evidence rules.
- references/legacy-cli.md: explicitly selected legacy CLI compatibility.
- references/evals.md: behavioral evaluation cases.
- scripts/: portable service/helper dependencies; copy the full directory.
- hooks/: optional deterministic adapter, template and pure policy tests.
- HOOKS.md: lifecycle, trust scope, setup and limitations.

Rollback: disable the new hooks, stop idle Bridge and restore explicit integrationMode=cli; restore/merge backed-up rules and MCP config without losing intervening user changes. Preserve all baselines, reports, immutable submissions and receipts. Never retry an uncertain executor without operator reconciliation. Real authenticated Codex and platform-specific hook installation remain local acceptance gates.
