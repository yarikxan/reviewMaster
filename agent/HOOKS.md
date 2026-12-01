# Optional MCP-first Codex hooks

The executable adapter in hooks/hook.mjs is opt-in. The application owns receipt/fingerprint algorithms; the hook uses scripts/check-receipt.mjs (publish --server) and the existing Agent Service for read-only preflight. It never writes report/feedback, starts a server, calls a model, polls, changes permissions or runs tests.

## Events

- SessionStart / UserPromptSubmit: remind an explicitly review-required task about its configured session. No baseline is fabricated, no session is selected by recency, no prompt is stored.
- PreToolUse: match apply_patch only; validate actual baseline before recognizable edits. On a submitted repair validate live resume authorization and persisted baseline (the original baseline may have a different receipt scope). Never match baseline MCP tools themselves.
- Stop: verify actual published receipt, baseline, repository fingerprint and current server report/workflow. A managed verifying state is valid until Bridge finalizes. Strict corrective blocking is limited to two exclusive marker files per actual turn (and stops when stop_hook_active); subsequent failures warn.
- PostToolUse: deliberately not installed; trusted service already persists receipts, and interpreting model tool output is not proof.
- Interrupt: no invented hook event. Bridge handles cancellation/process uncertainty; no publication is inferred from interrupted execution.

## Trusted scope and limitations

Set REVIEWMASTER_HOOK_MODE=warn (default), off, or enforce, and REVIEWMASTER_REVIEW_REQUIRED=1 for a review-required launch. Managed run implies required. Ordinary unmarked/read-only work is exempt. In explicit CLI integration mode these new checks are skipped. The adapter requires an exact REVIEWMASTER_SESSION_ID and canonical REVIEWMASTER_WORKSPACE and compares the hook cwd's Git root. It does not infer task mode from prompt text, parse arbitrary shell commands or protect all write-capable tools.

Enforcement additionally requires actual REVIEWMASTER_THREAD_ID and REVIEWMASTER_TURN_ID already present in BOTH MCP launch and hook environment and matching the real hook event. Codex may start MCP before a turn ID exists; no synthetic ID or late environment mutation is allowed. Session-worktree scope and missing/mismatched identity remain advisory, including the current Bridge which leaves turnId empty. Ordinary multi-turn sessions need a future trusted runtime identity mechanism before strict turn enforcement. A missing baseline in a resumed submission can be checked against the actual stored baseline only after matching live authorization. This is not a new capture.

Hook state is separate from application journals, under AGENT_REVIEW_DATA_DIR/hook-state; no transcript, source or secrets are recorded. Retry markers use exclusive creation, never modify receipt state. Marker retention is manual housekeeping when no relevant session is active; never delete application locks/receipts. Checks are advisory on unexpected input, unavailable data or unverified runtime identity; this is not a sandbox or security boundary.

## Installation and verification

Use hooks/hooks.example.json as a template. Merge entries into the existing hooks configuration without replacing other hooks. Resolve real absolute Node and installation paths and quote them for the installed platform shell. Review actual Codex version and official hook docs before accepting/trusting hooks. Keep warn mode until isolated real CLI traces confirm event names, tool names, input/output format, timeouts, workspace and env forwarding. No automatic trust/enforcement. Run node --test agent/hooks/policy.test.mjs for pure policy tests; they are not real Codex tests. No hook is installed on the user's machine by committing this folder.

Test a disposable task: exemption, baseline-before-edit, unavailable server, invalid/stale receipt, change after publish, cancellation, managed resume, concurrent worktrees, stop retry bounds, missing turn identity. Stop checker may be expensive for large repositories; timeout is not proof of failure or success. Preserve artifacts and report unresolved handoff. Disable by setting REVIEWMASTER_HOOK_MODE=off or removing only these hook entries. Restore backed-up configs only after checking intervening user changes.
