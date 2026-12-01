# Explicit legacy CLI compatibility (operator-selected only)

Use this reference **only** when trusted launch/operator context explicitly selects legacy CLI integration (including Bridge integrationMode:cli). It is not a fallback for failing or absent MCP in MCP mode. Keep the same methodology and boundaries in SKILL.md, baseline.md and contract.md. Install the entire skill/scripts directory and configure AGENT_REVIEW_APP_DIR, private data and trusted origin through the operator. Never construct HTTP requests or write server data directly.

| Operation | Existing review.mjs command (prepend node and installed helper path) |
|---|---|
| availability | health / ensure-server |
| list / snapshot | list / get SESSION |
| baseline | baseline-create DRAFT --repo ROOT / baseline-get SESSION --repo ROOT |
| amend | baseline-append SESSION CHANGE --repo ROOT --expected-baseline N |
| prepare | prepare DRAFT --repo ROOT --out REPORT |
| verify | verify REPORT --repo ROOT |
| publish | publish REPORT --repo ROOT [--expected-feedback N] [--submission UUID] |
| submission | submission SESSION UUID |
| preflight | resume-context SESSION UUID |
| managed verification | verifying SESSION |

Use actual absolute private paths and exact IDs, same Report v1, before/after and context classification. For ordinary first publication omit expected feedback; for update use analyzed live version, for remediation use immutable submitted version. The current shared service passes server-side atomic feedback preconditions when supported. Legacy REST without the precondition lacks this guarantee; do not downgrade current managed/MCP workflows. Full schema validation requires the installed application; do not claim skipped checks were performed. The skill requires a persisted baseline even where old CLI compatibility would only warn.

For manual/managed repair run resume-context before edits, read exact authorized immutable submission, reuse original baseline and IDs. alreadyPublished means no new edits. Managed verifying precedes quality gate; managed run identity comes from trusted environment. After confirmed publication stop; Bridge finalizes. Preserve exact draft on failure, use get SESSION to reconcile uncertain result and matching workflow, repeat only identical authorized payload; no blind bump, no new session, no direct HTTP. Keep all human-only operations prohibited. CLI output and exported files contain private data; do not log or transmit them.
