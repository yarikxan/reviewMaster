# Requirements baseline — local skill contract v1

Read when capturing intent, reloading an existing task, or amending scope. This is separate from the viewer's Report/Feedback v1. The format remains local; use the MCP baseline tools and trusted private artifacts.

## Capture before implementation

1. Determine the exact repository and task. Follow applicable AGENTS.md. Read the original user request/story, acceptance criteria, MR/PR comments and submitted human feedback if relevant. Read-only exploration is allowed before capture. Do not infer the original intent from an implementation plan or diff.
2. Use the exact task-scoped `sessionId` from trusted launch context (same pattern as Report v1); new launches use a unique ID. Check viewer session collisions if the viewer is reachable and the task is new; do not adopt a recent session by default. Existing tasks reuse their ID and original baseline. Use the actual original sources and prior report IDs for legacy sessions.
3. Create a private JSON draft inside the trusted artifact root outside the repo. Split obligations into independently testable behaviors; record negative cases and limits where relevant. Keep assumptions and technical decisions separate from requirements. Preserve source wording when available and permitted; omit/redact secrets, describe omissions. Do not convert an ambiguity into approved scope. If it blocks implementation, raise it.
4. Call `create_baseline` before the first product/test edit. It records Git metadata itself and publishes an immutable local snapshot. If it fails, stop the baseline-dependent workflow and report why. Do not manually overwrite the artifact.
5. Return the `sessionId`, path and capture mode to the parent task. Implementation continues under the original user authorization. Baseline-only mode does not publish to the viewer or edit product code.

If implementation preceded capture, use `retrospective` and explain what original sources and comparison base are actually available. The helper's Git state then describes **capture time**, not the original pre-edit state. Never invent a prior dirty snapshot or claim this is a pre-implementation record. Report the retrospective limitation in `knownLimitations`.

## Draft format (example, not real task)

```json
{
  "schemaVersion": 1,
  "sessionId": "pdf-global-search-42",
  "captureMode": "pre_implementation",
  "task": {
    "title": "Глобальный поиск по PDF",
    "originalText": "Реализовать поиск по всем страницам PDF с подсветкой совпадений"
  },
  "requirements": [
    {
      "id": "R-001",
      "title": "Глобальный поиск",
      "description": "Поиск должен охватывать все страницы документа",
      "source": { "kind": "user_request", "originalText": "Поиск по всем страницам PDF" },
      "acceptanceCriteria": ["Совпадения находятся и на неотрендеренных страницах"]
    },
    {
      "id": "R-002",
      "title": "Подсветка совпадений",
      "description": "Найденные совпадения визуально выделяются",
      "source": { "kind": "user_request", "originalText": "с подсветкой совпадений" },
      "acceptanceCriteria": ["Найденные совпадения выделяются в текстовом слое"]
    }
  ],
  "constraints": [],
  "assumptions": [],
  "openQuestions": []
}
```

Optional `baseCommit`: a justified, resolved full Git commit hash. Default for pre-implementation is initial HEAD; retrospective capture does not guess a comparison base. Optional `captureNote` is mandatory for retrospective capture; use it for source/uncertainty notes. All listed other fields required. Requirements use Report v1 `id`, `title`, `description`, `source` plus nonempty `acceptanceCriteria` array. The latter is skill-only; do not include it in Report v1. Maximum 200 requirements, 200 entries per text array, 5 MiB UTF-8 per local artifact/projected inventory; string bounds follow report semantics. Capture adds `repositoryRoot`, actual UTC `capturedAt`, and `git` with branch/HEAD/base, dirty flag, porcelain status/path entries, SHA-256 digests of staged and unstaged diffs. Missing branch/HEAD/base is null. Untracked names are recorded, not their content; hashes are fingerprints, not recoverable snapshots. Do not claim attribution for subsequent edits to an already dirty file solely from this metadata. Report `before` means the actual comparison commit, not necessarily the initial dirty tree. Document that distinction if significant. Do not create a commit or stash for capture.

## MCP and persistence

Use actual absolute private artifact paths, not the placeholders below. The operator supplies the canonical workspace and REVIEWMASTER_ARTIFACT_DIR. AGENT_REVIEW_DATA_DIR is outside the worktree; baseline storage remains local even if the viewer is on another LAN machine. Do not put secrets in drafts or logs. For the explicitly selected legacy CLI only, see [legacy-cli.md](legacy-cli.md).

| MCP tool | Example arguments |
|---|---|
| create_baseline | {"draftPath":"/private/artifacts/baseline-draft.json"} |
| get_baseline | {"sessionId":"example-task","includeSnapshot":true} |
| append_baseline | {"sessionId":"example-task","changePath":"/private/artifacts/change.json","expectedBaselineVersion":0} |

Pass workspace only when required to select an exactly allowlisted root. Read the exported artifact from get_baseline to obtain the complete effectiveRequirements, dispositions and journal. Check ok:true and succeeded receipt for mutations.

Storage:

```text
~/.agent-review/
  baselines/
    baseline-pdf-global-search-42/
      baseline.json
      change-000001.json
      change-000002.json
  sessions/
    session-pdf-global-search-42/
      report.json
      feedback.json
```

`baseline.json` is written once. Subsequent changes are immutable numbered events, with UTC timestamp, sequence, and change payload. The helper uses same-directory temporary files, fsync and exclusive hard-link publication; it requires a local filesystem supporting hard links (e.g. ordinary APFS/NTFS/ext4). It never replaces existing snapshots or journal events. No direct file edits. A concurrent append loses on the exclusive name or expected version; reread and reconcile, not blind retry. If data are incomplete or invalid, stop and diagnose; don't reset. Backup this local directory if persistence beyond disk loss is needed. The helper binds a baseline to its canonical Git worktree root; moving a worktree needs deliberate migration, not accidental cross-repo reuse. Use exact session ID after context compaction/restart; do not select by recency. The exported `get_baseline` snapshot contains original data plus `baselineVersion` (0 initially), `requirementChanges`, `effectiveRequirements` and `dispositions`. The exported artifact contains private task data.

## Maintain during implementation and remediation

An ordinary correction to implementation keeps its requirement ID and text. A new independently checkable obligation gets a new ID; if discovered by agent, explain its necessity and link to original goal in `reason`. Record it before implementing that additional behavior when feasible, or disclose later discovery. User-approved scope expansion uses the actual human source, not a fictional story. Append only through append_baseline (or explicitly selected legacy CLI).

Example `change.json` for discovered obligation:

```json
{
  "kind": "add_requirement",
  "reason": "R-001 requires ignoring stale results when a new search starts.",
  "requirement": {
    "id": "R-003",
    "title": "Устаревшие результаты",
    "description": "Результат старого поиска не перезаписывает новый",
    "source": { "kind": "agent_discovered" },
    "acceptanceCriteria": ["При быстрых последовательных запросах отображается результат последнего"]
  }
}
```

For explicit human-authorized material changes, use `change_requirement`: same `requirementId` and complete replacement `requirement` with that ID, `reason`, and `authorization` (source object with human kind and actual nonempty originalText, reference when available). The old requirement stays in the initial snapshot/journal; do not use this to fit code to an unmet criterion. For explicit deferral, supersession, or reactivation use `set_disposition` with `requirementId`, `disposition` (`deferred`, `superseded`, `active`), `reason`, and same authorization shape. No deletion operation exists. The helper validates the recorded shape, not whether the quoted human authorization is genuine; the agent must verify actual source. Do not mark requirements deferred/superseded on agent judgment alone. Human feedback questions and implementation-level corrections normally do not change baseline. Use actual comment UUID for new human_review obligations or authorized changes. Append a `change_requirement` before changing the implementation to follow revised scope, if feasible.

## Reconcile report

Load the current baseline before drafting and again before publication. Use all `effectiveRequirements` exactly for ID, title, description and source; map their criteria to the actual code and verification. Include every original ID, even deferred/superseded ones: explain their disposition and reason in summary/knownLimitations, use the actual supported implementation status (`implemented`, `partial`, `missing`), do not invent a new status or imply an intentionally deferred requirement is a failure of scope. For changed wording, explain authorized change and provenance; original text remains in the local journal. Preserve the recorded Git comparison base when known. Any missing criterion, unverified behavior, or untraced change must be visible. The helper rejects omitted/added/rewritten requirement rows when they disagree with persisted inventory, but does not judge semantic coverage or genuine authorization. MCP prepare_report, verify_report and publish_report require a matching baseline; the legacy CLI warning path must not be used to bypass it. If baseline cannot be captured/reconstructed, keep a clearly provisional draft and disclose blocker instead of publishing. No baseline fields are sent to the server.
