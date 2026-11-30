# Optional Codex hooks

This is an integration design, not executable hooks. The locally installed hook scripts are not part of this package. Before implementing, consult https://learn.chatgpt.com/docs/hooks and the installed CLI's actual event payloads/configuration.

- UserPromptSubmit: register session/turn/worktree, distinguish required/exempt/undecided via explicit helper state, recover managed context.
- PreToolUse: verify baseline before reliably identifiable product/test edits (e.g. apply_patch); start in warn mode. Do not attempt arbitrary shell parsing. Read-only and exempt tasks must work normally.
- Stop: verify matching baseline, actual report publication and code fingerprint, including submission/run for managed work. Block with a specific corrective instruction at most twice; then disclose unresolved handoff. Managed verifying is valid after confirmed publication: Bridge must finish after process exit. If server is unavailable, preserve valid private draft and record blocker. Cancel/uncertain execution must stop safely.
- Keep hook state separate from server data; key by task/turn/worktree; use atomic writes, no secrets or transcripts. Fingerprint actual staged/unstaged/untracked content and relevant Git state. Helper must record actual successful operations, not just model claims.
- Hooks never call LLM, wait for humans, start other sessions, run tests again or bypass permissions.

Back up and merge existing config, keep hooks in warn mode until isolated real CLI smoke tests pass, then explicitly enable enforcement. Preserve existing hooks. Test read-only/exempt work, missing baseline/report, stale fingerprint, concurrent sessions, unavailable server, managed verifying/cancellation, recovery and loop limits. Document disabling and rollback.
