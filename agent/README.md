# Codex integration

This folder contains a portable implementation-review skill and optional AGENTS.md instructions. It contains no local user configuration, credentials or runtime review data.

## Install

1. Install ReviewMaster and Node.js >=22 using ../README.md and ../SERVICE-SETUP.md.
2. Back up existing agent rules and skill. Copy the complete implementation-review directory to the active Codex skill directory (normally ~/.agents/skills/implementation-review). Merge AGENTS.example.md into applicable AGENTS.md (normally ~/.codex/AGENTS.md for global rules); do not replace unrelated instructions. Restart/reload Codex if needed.
3. Set AGENT_REVIEW_APP_DIR to the absolute ReviewMaster installation directory. Configure AGENT_REVIEW_DATA_DIR, AGENT_REVIEW_HOST, AGENT_REVIEW_PORT, AGENT_REVIEW_TOKEN and optionally REVIEWMASTER_URL and REVIEWMASTER_VIEWER_URL consistently with the application. Keep credentials and absolute machine-specific settings private. Do not commit .env files, private Bridge configs, baseline, reports or feedback.
4. Run from this folder:
```sh
node --test implementation-review/scripts/*.test.mjs
node implementation-review/scripts/review.mjs ensure-server
```
For shells without glob expansion, pass the two .test.mjs paths explicitly. Use a disposable repository to test baseline, report and feedback before real work. See ../AGENT-INTEGRATION.md for local Bridge registration, exact resume IDs, safety and recovery. No automatic continuation by default.

## Files

- AGENTS.example.md: optional generic workflow/quality instructions.
- implementation-review/SKILL.md: routing, baseline, analysis, publication and feedback workflow.
- references/analysis.md: requirements traceability and evidence methodology.
- references/baseline.md: persistent requirements and change history.
- references/contract.md: Report/Feedback v1 and helper commands.
- references/workflow.md: immutable submission, Bridge and human handoff.
- references/evals.md: behavior evaluation scenarios.
- scripts/review.mjs: exact extraction and verification of implementation and context snippets, validation, API client and publication.
- scripts/baseline.mjs: baseline storage and reconciliation.
- scripts/*.test.mjs: isolated helper tests.
- HOOKS.md: optional hook integration design and installation checklist; hook implementation is not bundled.

The bundled skill is the standalone workflow version, before local hook-specific changes. It remains usable without hooks. Report v1 now supports optional per-requirement context for unchanged code. Update the complete installed skill and merge the updated AGENTS instructions, not just SKILL.md: the helper also needs context-aware extraction and verification. Do not mix individual files from different skill versions. Real authorized Codex/Bridge smoke testing is a separate step.
