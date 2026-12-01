# Analysis playbook

Use this when constructing or refreshing a matrix. The goal is to support the developer's mental model: expected behavior → actual behavior → decisive evidence → confidence and remaining questions. This is not a replacement for a full security or code review.

## 1. Freeze intent, then inspect the code

Before product-code/test edits for an implementation task, persist the original inventory using [baseline.md](baseline.md). For report generation, load the effective inventory and amendment history instead of decomposing the finished code again. A retrospective baseline is only a fallback and must be disclosed. Create a compact working inventory of each independently checkable obligation, its source, acceptance conditions, and ID. Include negative criteria, constraints, error behavior, migration/compatibility, and nonfunctional requirements if explicitly stated. Keep the user's terminology. Record contradictions and missing context rather than silently choosing one interpretation. Do not treat an implementation plan as an approved requirement unless the user approved it.

| Input | `source.kind` | `source.reference` | Handling |
|---|---|---|---|
| Analyst user story / acceptance criteria | `user_story` | Story ID/link if actually supplied | Preserve original text and split independent acceptance criteria, not every implementation step. |
| Direct user instruction | `user_request` | Known task reference if any | Separate requested behavior from suggested implementation. |
| Obligation discovered by agent | `agent_discovered` | Actual context if helpful | Explain why necessary, which original goal it supports; do not represent it as analyst intent. |
| External MR/PR review | `mr_review` | Actual comment ID/link | Preserve the request and its context; distinguish question, suggestion, blocking request and already resolved thread. |
| New obligation from the viewer | `human_review` | Actual feedback UUID | Only use when feedback genuinely adds an independent requirement. Ordinary fixes and questions stay on the original requirement. |

Use `originalText` for actual source wording when available and permitted (bounded by schema). Do not fabricate exact quotes from memory. Redact/omit secrets and note omission; never treat redacted text as a verbatim quote. If one source sentence has several acceptance criteria, retain the same source identity and original wording as needed, but give each requirement a distinct stable ID. A vague task can yield an explicitly labeled `agent_discovered` decomposition; if no reliable intent is available, do not claim traceability to an original story. Ask or draft a provisional inventory, rather than make up a finished report.

Good granularity: one row is one independently reviewable expected behavior or review obligation. Do not make a separate requirement for every file, hook, CSS rule, or test. Merge duplicate requests only if their semantics are genuinely identical and retain provenance in allowed textual fields; do not discard distinct source obligations. Keep existing IDs and meaning across revisions. Append new IDs (never recycle removed ones; inspect orphan feedback IDs as well). Do not remove a requirement merely because it was not implemented, or silently relax its description to fit the code. Remove/supersede only with user-authorized scope changes, explaining which prior IDs and why in `knownLimitations`. If a split is needed, preserve the original obligation/ID when possible and add new IDs only for genuinely distinct obligations; otherwise document the explicit migration. No full history exists on the server, so don't assume absent historical IDs are available.

## 2. Establish the implementation snapshot

Use non-destructive commands appropriate to the repository. Examples (run in the target repo, resolve actual base ref first):

```sh
git rev-parse --show-toplevel
git status --short --untracked-files=all
git rev-parse HEAD
git branch --show-current
git diff --name-status
git diff --cached --name-status
git diff --name-status <resolved-base-commit> --
```

`git diff <base> --` covers tracked changes relative to the worktree, not untracked files. Inspect the base-to-HEAD diff if committed changes matter and use status to identify additions/renames/deletions and untracked files. A feature comparison may use a merge base of the verified MR target and HEAD; a bugfix may have an explicit before commit or no reliable baseline. Never assume main/master or use a merge-base without establishing the target. Avoid reading unrelated dirty work; if relevant changes cannot be attributed, state this. Do not fetch, switch branches, stash or reset just to get a comparison. Existing code outside the diff may supply essential evidence in context, not as implementation changes. If analyzing a historical commit rather than the current checkout, use a user-provided appropriate checkout/worktree or report that the bundled helper cannot materialize that snapshot; do not silently substitute current source. Record observed `git` metadata, including `workingTreeDirty`; omit unknown fields and sanitize repository identifiers. For `before`, use a resolved full Git object ID from the selected baseline (not a movable branch name). For `after`, use the current target repository working tree. Do not claim dirty code is part of `headCommit`.

## 3. Follow behavior, not filenames

For each obligation:

1. Locate the entry point (UI action, route, API, event, task, CLI, public function or config) and trace execution to the relevant state transition, data transformation, side effect and result. Follow only paths necessary to explain the requirement.
2. Find decisive conditions and dependencies, including validation, permissions, fallback, cancellation, lifecycle/cleanup, error handling, concurrency, boundary cases or integration where relevant. Look for counterexamples: unconnected helper, missing call site, dead code, fallback that defeats the change, stale data, alternative entry point, tests that don't exercise the branch.
3. Explain actual implementation in a few specific sentences: trigger → responsible symbol → mechanism → observable result. A refactor should explain what changed and which behavior is preserved. Identify the limitation or missing path if any. Avoid generic praise, line-by-line narration or speculation about private developer intent.
4. Add code references in logical execution order, usually 1–4 decisive fragments of roughly 5–35 lines. These are guidance, not mandatory limits: include enough context to review the branch or wiring. Use multiple references for disjoint code; never splice them, insert ellipses or copy a diff as if it were source. Include test code references if useful, but not as a substitute for production evidence. For deleted behavior, inspect `before` and current evidence that establishes removal; a before snippet alone does not demonstrate removal. Use file-only references for binary/deleted-in-after/large or confidential content only when the file exists on the selected side; explain missing evidence. The helper uses exact source lines and handles CRLF. Inspect the materialized snippets for secrets before publication; choose smaller safe ranges or file-only refs, do not alter captured snippet text.
5. Separate facts from judgment in `rationale`: cite documented decisions if present; for inferred tradeoffs say "По коду можно предположить…" / "Inferred tradeoff…". If rationale is unknown, omit it or say so. Explain why this mechanism satisfies the criterion, alternatives only if meaningful, and concrete tradeoffs. Do not invent a design history.

## Mandatory separation of implementation and context

Report v1 now supports optional `requirements[].context: {summary, references}` (schemaVersion remains 1). Implementation summary and references must describe **actual attributable task changes only**. Before selecting each fragment, inspect its actual diff against the original task comparison base, including task commits, staged/unstaged/untracked changes; exclude pre-existing dirty changes. A changed file alone is not proof that a cited symbol changed. Use `git diff --no-ext-diff --unified=0 <resolved-base-commit> -- <relative-file>` to locate tracked changed ranges, then inspect source and scope (including moves/renames). Do not guess attribution when baseline evidence is insufficient; disclose uncertainty.

- Changed imports, calls, wiring, definitions, tests and configuration: implementation references with actual `side: "before"` / `"after"` as applicable. Include only necessary adjacent unchanged lines. Removed code uses before; do not fabricate an after snapshot.
- Relevant existing unchanged helpers, contracts, dependencies, tests or decisions: context summary and references, even if they are in a changed file. Context references have `file`, optional `symbol`, and optional inclusive `startLine`, `endLine`, `snippet` (all three together in prepared reports). **No side field**. Context snippets come from current source. Both summary (nonblank) and references (0–30) are required when context exists; omit the block if unnecessary.
- Example: replacing a local formatter with an existing shared formatter: implementation contains changed import/call and removed local definition; context contains the unchanged shared formatter. Say reused, not created. If the shared formatter was itself modified, show its changed range in implementation.
- If a requirement was already satisfied, explicitly say no change was necessary, use empty implementation references when appropriate, and cite existing evidence as context. Do not invent before/after pairs. Actual test execution remains verification.
- In every revision use the original task baseline, not the preceding report: earlier task changes still present remain implementation. Reclassify inaccurate references from previous reports; do not hide real changes in context.

Before publishing, audit every implementation reference for an attributable change within the cited range or actual file-level operation; move relevant unchanged standalone fragments into context and correct misleading summaries. Verify context relevance and absence of task changes. Context does not count toward reverse change coverage. Exact snippet/schema validation alone does not establish attribution.

### Implementation status rubric

| Value | Meaning | Example |
|---|---|---|
| `implemented` | Inspected actual code/config supports all parts of the stated requirement, including necessary integration. No known contradictory evidence. This is not a runtime test or acceptance. | Request generation guard is checked before every result-state write; cleanup is wired. |
| `partial` | Some obligation is met, or the decisive integration/evidence is incomplete or ambiguous. Explain precisely what is present and what cannot be confirmed. | Helper exists but the alternate call path bypasses it; feature implemented but one explicit scenario is missing. |
| `missing` | Required behavior is absent in inspected scope, contradicted by actual behavior, or there is no substantiated implementation after reasonable inspection. Distinguish "not found in inspected scope" from proven absence. | No handler for required validation; explicit reviewer request remains unimplemented. |

No `unknown` enum exists in v1. When scope or evidence is inaccessible, use `partial` for a supported subset or `missing` for no substantiated implementation, explicitly describe the uncertainty and do not imply proven absence. If evidence is insufficient to identify even the obligation, stop or keep a provisional draft. An irrelevant failed test does not automatically make a requirement missing; an observed failure of the required behavior is counterevidence and must affect its assessment. Do not mark a requirement implemented solely because a file was changed, a test name exists, or the previous report said so. Don't convert review status into implementation status.

### Example of explanation quality (illustrative, not evidence)

Weak: "Added AbortController in useSearch.ts; improved performance."

Better: "The submit handler aborts the previous request, creates a new controller and passes its signal to the fetch call. The catch branch suppresses AbortError, so intentional cancellation does not trigger error UI. However, the unmount path has no cleanup; this is a separate unmet lifecycle criterion."

Use actual references proving these statements, including the handler and catch branch. If the cleanup criterion wasn't requested but necessary, label it `agent_discovered`, not a user story.

## 4. Verification and limitations

Prefer safe, targeted existing tests/checks relevant to changed behavior. Inspect actual commands and outcomes; reuse already observed run evidence only if tied to the same snapshot and clearly labeled. For each verification entry choose exactly the appropriate type and status. `passed` means the specified check actually ran and succeeded; `failed` means it ran and failed (include relevant failure); `not_run` means it wasn't executed (include why or how to run). Include command, specific test/scenario, exit code if observed and concise output in `evidence`; never invent a log or claim that a test passed because it exists. Static inspection is not a passing unit/integration/manual test. A successful typecheck/lint only proves its actual scope, not functional correctness. If tests cannot run safely (missing deps, environment, production access), do not install dependencies or touch production without authorization; record blocker and manual steps. Don't put secrets or full noisy logs in evidence.

For high-risk behaviors seek negative/boundary checks. For UI, consider an actual safe local interaction or a precise manual recipe; screenshots alone do not prove all flows. v1 has no attachment field: don't invent screenshots/diagram fields. For performance claims, report real measurement conditions or lack of measurements; don't assert "faster" from intuition. Report test failures and limits even if inconvenient.

## 5. Two-way traceability audit

- Forward: compare the persisted baseline, its amendments, and the inventory of original criteria and actionable review comments against the resulting matrix. Ensure none disappeared, including not implemented criteria. For each `implemented` item ask which source line establishes the decisive behavior and whether integration is actually wired.
- Reverse: compare in-scope changed files and significant semantic changes against implementation references; context does not count as change coverage. Investigate relevant unreferenced changes (including package/config/tests and deletions). A file reference is not proof every hunk is explained. If a necessary but previously unrecorded obligation is genuinely discovered, label it appropriately; otherwise describe unexplained, incidental or unrelated changes in `knownLimitations` with paths and uncertainty. Don't retroactively justify scope creep by inventing user stories. Don't count unrelated existing dirty files as agent changes.
- Recheck current code and materialized snippets right before publishing. Report scope and coverage limits honestly. Do not add non-v1 properties for decisions or unmapped files; use `rationale` / `knownLimitations`.

## 6. Feedback across iterations

For remediation on the current app, use only the immutable submission obtained through `resume-context SESSION UUID` (see [workflow.md](workflow.md)); `GET /api/sessions/:sessionId` supplies live state, not the repair scope. For read-only feedback summaries or explicit legacy fallback, use the consistent report/feedback snapshot. Open comments may be questions, not all requests. Consider `reviews` separately; `changes_requested` is a review decision, not a new specification without details. Match by stable `requirementId` and UUID, considering `reportRevision`, title snapshot, `updatedAt`, previous and current code. Comments can refer to removed requirements; do not silently lose them, resurrect a row with a new meaning, or implement an obsolete request without checking. Ask when a contradiction would materially change scope. Do not redo resolved comments unless explicitly asked or new evidence warrants mentioning them.

In analysis-only mode, explain existing changes against relevant open comments. In fix mode, only edit code to satisfy authorized actionable comments, not every suggestion/question indiscriminately. Do not reapply a previous correction merely because its comment is still open: compare its actual text/version, previous report explanation and current code/test evidence. A still-satisfied correction is explained without editing; a changed comment or regression is reconsidered. Keep a working ledger per open UUID: addressed (with actual code/test evidence), partly addressed, not addressed (reason), question answered, or needs clarification. These labels are explanatory text, NOT feedback statuses or new enum fields. In `summary` or `rationale` add concise visible lines such as `Замечание <UUID>: учтено в ...; повторная проверка человеком.` For unresolved/orphan/conflicting notes use `knownLimitations`. Keep the original requirement description intact unless the human explicitly changed scope; record that authorized amendment in the local baseline journal first. New independent obligations may use `source.kind: human_review` and actual UUID. Don't duplicate ordinary comments as requirements. Keep original IDs even if implementation changes completely.

For a submitted iteration, compare to the immutable `feedbackVersion` and exact submission/run, not to the live version. Mention submission UUID, submitted revision and version actually analyzed in report `description` (plain text, not new fields). New or edited live comments after submission are for the next review; do not incorporate them. For ordinary non-submission analysis, compare latest `feedback.version` to the snapshot used and reconcile new/edited comments before claiming coverage; this is only preflight, not an atomic server condition. Do not promise all future comments were processed. Never set `accepted`, mark comments `resolved`, or modify feedback files; older reviews become stale per viewer rules even for unchanged requirements. Reanalyze entire report for revision updates; if nothing changed, prefer no new publication for ordinary analysis unless requested. A submitted repair run must publish exactly the next revision even if only explanations changed. After publication disclose if live feedback advanced, without processing or mutating it.

## Research basis (design guidance, not runtime requirements)

- OpenAI [Build skills](https://developers.openai.com/codex/skills), [Rethinking skills and prompts](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra), [Testing Agent Skills Systematically with Evals](https://developers.openai.com/blog/eval-skills): narrow routing, concise procedure, optional references, evaluate outcomes and process. The detailed analysis and contract are separate from SKILL.md; deterministic operations have a small helper.
- NASA [Bidirectional traceability](https://swehb.nasa.gov/spaces/7150/pages/16450285/SWE-052%2B-%2BBidirectional%2BTraceability%2BBetween%2BHigher%2BLevel%2BRequirements%2Band%2BSoftware%2BRequirements): unique stable IDs, completeness and reverse coverage. Adapted here without importing a heavyweight compliance process.
- Wurzel Gonçalves et al., [Code Review Comprehension (2025)](https://arxiv.org/abs/2503.21455): context building followed by code inspection and comparison of expected with actual solutions; adapted into intent-first behavior walkthroughs.
- Simon Willison, [Linear walkthroughs](https://simonwillison.net/guides/agentic-engineering-patterns/linear-walkthroughs/): generate explanations around real extracted code, rather than manually reproducing it. Adapted into direct snapshot extraction and explicit verification evidence.
