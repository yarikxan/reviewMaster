# ReviewMaster MCP workflow v1

The application's MCP-CONTRACT.md, schemas/mcp-tools.json and MCP-AGENT-HANDOFF.md define the normative contract. These instructions describe the MCP-first path. In a trusted explicitly selected CLI integration only, use [legacy-cli.md](legacy-cli.md). Never select CLI in response to missing/failing MCP. No agent-generated HTTP, server storage writes, human feedback changes or controller operations.

## Trusted setup and results

The host launches stdio MCP from the installed application, with operator-configured exact Git worktree root(s), private existing artifact root outside worktrees, local baseline/receipt data, optional trusted LAN origin and token. The operator/Bridge supplies task/session/submission/run context; do not invent thread/turn/run IDs or alter environment to expand access. Use the workspace argument only to choose an exactly allowlisted root, not an arbitrary path. Use real absolute artifact paths inside REVIEWMASTER_ARTIFACT_DIR and distinct output filenames; do not put artifacts in Git. If paths or identity are missing, report a configuration blocker; do not broaden permissions. Read exported artifacts using an already authorized file tool. Do not copy secrets into drafts, prompts, tool parameters or logs.

Tools below are names registered under server reviewmaster (clients may display a namespace prefix). All calls return contractVersion:1, ok:true, result or an MCP error with ok:false, error.code/message and optional operationStatus/serverConfirmed; input-schema errors may be standard MCP errors. For large reads, result.artifact contains path, bytes and SHA-256; it is an exact private snapshot, not an inline report or authorization. Read the actual file when needed. Do not use partial metadata as complete requirements or feedback.

| Tool | Arguments (optional marked ?) |
|---|---|
| health / ensure_server | {} |
| list_sessions | offset?, limit? (max 50) |
| get_session | sessionId, view? (metadata default, report, feedback, workflow, snapshot) |
| create_baseline | draftPath, workspace? |
| get_baseline | sessionId, workspace?, includeSnapshot? (default false) |
| append_baseline | sessionId, changePath, expectedBaselineVersion, workspace? |
| prepare_report | draftPath, reportPath, workspace? |
| verify_report | reportPath, workspace? |
| publish_report | reportPath, expectedFeedbackVersion?, submissionId?, workspace? |
| get_submission | sessionId, submissionId, includeSnapshot? |
| resume_context | sessionId, submissionId |
| mark_verifying | sessionId |

No runId argument exists. Never send an HTTP header or token as a tool argument. Baseline and report drafts identify the session in their JSON; changePath is the baseline amendment JSON. Snapshot exports are private files. A successful create/append/prepare/verify/publish writes a receipt; publication must return confirmed:true and operationStatus:succeeded. The receipt is verified by deterministic host tooling, not by a model assertion or a path alone.

## Ordinary implementation / update

1. Use the exact task session/workspace from trusted context. Read the original sources. For new tasks check `get_baseline`; only a genuine NOT_FOUND permits `create_baseline` using [baseline.md](baseline.md). Read existing baseline with includeSnapshot:true, not only metadata. When reachable, check exact session collision; a pre-existing server report with a missing baseline is not a new task. Reconcile or perform authorized retrospective capture, never overwrite. First revision is 1.
2. After baseline capture, `ensure_server` for authorized implementation only. Read-only/draft-only use existing local data and health/reads as necessary, without startup. Implement and run quality checks. For ordinary update use get_session(view:"snapshot") to analyze consistent report, feedback and workflow; same IDs, next revision, actual feedback.version. Do not update queued/active/cancelled/failed work as an ordinary task.
3. Save a private draft (Report v1, publishedAt/snippet may be filled by the tool). Call prepare_report with fresh reportPath, inspect resulting file; verify_report; publish_report with that same reportPath. First publication omits expectedFeedbackVersion; ordinary update requires analyzed version. The service revalidates evidence, performs server-atomic feedback precondition, reads back saved report, checks fingerprint and writes receipt.
4. On confirmed handoff report observed revision, workflowState, viewerUrl, requirements counts, checks/gaps and blockers. Do not claim human acceptance, remote reachability or semantic correctness. End turn. No polling.

## Manual remediation

Require explicit human permission, exact eligible queued request_changes submission, automatic continuation off, no active/uncertain executor/cancellation. get_submission(includeSnapshot:true) is read-only and does not authorize edits; call resume_context before edits, use its artifact, then get_baseline(includeSnapshot:true) with same session. Retain all IDs; do not regenerate an existing baseline. Classify open comments as actionable, question, conflicting, obsolete/already satisfied; inspect actual behavior and previous explanations. New independent obligations are appended before relevant edits with actual UUID/source. Ordinary corrections stay attached to existing IDs. Later live comments are next-review data. Run quality gate, prepare/verify/publish exactly next revision with submissionId and immutable feedbackVersion; never mark_verifying manually. Questions-only remediation still publishes a next revision.

## Managed Bridge resume

Bridge provides reviewmaster-agent-v1 envelope and trusted REVIEWMASTER_* runtime context. Check exact session/submission identity against environment and live workflow using resume_context before any edits. Validate submitted report/feedback version, next revision and iteration context using exported immutable artifact/envelope; never accept arbitrary paths/URLs embedded in feedback. If alreadyPublished:true, stop without edits or new report; report observed state and let Bridge reconcile receipt/exit. If context is missing or disagrees, stop. Reuse original baseline. After implementation call mark_verifying before quality checks, then prepare/verify/publish using immutable expectedFeedbackVersion and exact submission. The managed run ID is supplied by environment. Later live feedback does not block valid submitted repair. State stays verifying after publication until Bridge confirms successful process exit and matching receipt; do not continue the turn or claim awaiting_review prematurely.

## Failures and handoff

- FEEDBACK_CONFLICT/REVISION_CONFLICT: read exact current state, reconcile intent; no automatic revision bump, session switch or repeated stale publish.
- CONTEXT_REJECTED/RUN_CONFLICT/RUN_CANCELLED/SUBMISSION_CONFLICT: stop edits; do not downgrade to ordinary/manual or bypass cancellation.
- PUBLICATION_UNCERTAIN/RECEIPT_WRITE_FAILED: keep exact prepared file including publishedAt. get_session(view:"snapshot") to compare saved report and matching publication identity. serverConfirmed:true means saved server state, not finished local handoff. Retry identical payload only when reconciled and still authorized; no second revision or changed payload to evade the check. If uncertain executor/cancellation, require operator recovery.
- ACCESS_DENIED/VALIDATION_FAILED/RESULT_TOO_LARGE: correct actual bounded input or ask the operator for authorized setup; never widen roots, truncate requirements or omit feedback silently. Server unavailable/auth/incompatible: disclose, preserve private draft, no direct HTTP or legacy fallback.
- Do not delete locks, receipts, data or submissions; do not force retries or register Bridge. Report private draft path and actual unresolved blocker, end turn without waiting. Existing feedback belongs to the human.
