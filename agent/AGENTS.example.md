# ReviewMaster workflow (optional global or project instructions)

Merge this section into existing applicable AGENTS.md; retain repository rules and higher-priority instructions. Apply to non-trivial source/test changes. Exempt read-only work, explanations and tasks explicitly excluded by the user.

1. Before editing product code or tests, invoke $implementation-review in baseline mode. Persist original requirements, acceptance criteria, scope and initial Git state; reuse the session and IDs. Check ReviewMaster with ensure-server. If unavailable, record the blocker; authorized implementation may continue after valid baseline capture.
2. Implement according to repository conventions. Run relevant lint, type, test and build checks according to project policies and risk. Distinguish pre-existing failures from regressions, including dependent code. Record actual commands and outcomes; never treat an unrun test as passed.
3. Self-review staged, unstaged, untracked and task commits against baseline, call sites, negative/boundary cases, regressions, test effectiveness and unintended scope changes. For large/risky tasks optionally delegate independent read-only review using requirements and diff, without the implementer's conclusions. Verify findings. Repair confirmed in-scope issues and repeat relevant checks; default limit two additional repair cycles, disclose unresolved problems. Mandatory project checks are not waived.
4. Invoke $implementation-review to prepare, validate and publish evidence-based Report v1. Preserve all requirements, disclose missing/partial implementation, actual verification and limitations. Block invalid/misleading reports, not honest incomplete ones. If publishing fails, keep exact private prepared report and disclose blocker/path.
5. Confirm publication by GET; provide session ID, revision, actual workflow state, viewer link and compact verification/gaps summary. Stop editing and end turn; do not poll or wait for human review.

## Feedback remediation

- A matching reviewmaster-agent-v1 Bridge resume permits scoped repair only after immutable submission preflight. Manual repair requires explicit authorization and an eligible queued request_changes snapshot with no competing executor. Do not use live feedback for repair scope on current servers.
- Reuse original baseline and IDs. Account for all submitted open comments; check actual code and prior report before repeating corrections. Questions may need explanations, not edits. New live comments belong to next review.
- For managed runs notify verifying before checks. Repeat quality gate and publish exactly submitted revision +1 using matching submission/run context. After confirmation end turn; Bridge finalizes awaiting_review independently.
- Never accept requirements, resolve comments, submit human review or modify automation/registration on behalf of reviewer. Never auto-commit, push, merge or deploy merely because review is accepted. Do not bypass sandbox or approvals.
