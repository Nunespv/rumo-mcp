# Rumo MCP Contract

Version: 0.1 draft

This document defines the first MCP surface for Rumo. It sits on top of the vault contract and gives AI clients a disciplined way to read context, write run artifacts, and create reviewable proposals.

The MCP should be boring, explicit, and conservative. Its job is not to be clever. Its job is to keep the human, AI, and vault grounded in the same references.

## Purpose

The Rumo MCP lets an AI client:

- Read the user's current book.
- Resolve stable reference IDs.
- Build a context pack for a Jawz Loop.
- Save a raw run artifact.
- Create proposed claims, decisions, or thesis updates.
- Support human review without silently promoting AI output to truth.

## Relationship To The Vault

The vault remains the source of truth.

The MCP is only an interface over the vault:

```text
AI client
  -> Rumo MCP
  -> local vault files
  -> generated index
```

Rules:

- Tools should cite reference IDs in responses.
- Tools should write Markdown and JSON files that conform to `docs/vault-contract.md`.
- Generated indexes can be rebuilt.
- AI-created changes should default to `proposed`.
- Canonical writes require explicit user intent.

## Runtime Assumptions

Initial runtime:

- Local MCP server.
- One configured vault path.
- Filesystem-backed reads and writes.
- No hosted Rumo service.
- No required sync provider.

Configuration should happen at server startup, not through every tool call.

Example conceptual startup:

```text
rumo-mcp --vault ~/RumoVault
```

The implementation may change, but the product contract should remain: the server is pointed at one user-owned vault.

## Response Envelope

All tools should return a consistent response shape.

```json
{
  "ok": true,
  "data": {},
  "references": [],
  "changed_files": [],
  "warnings": []
}
```

Fields:

- `ok`: whether the operation succeeded.
- `data`: tool-specific payload.
- `references`: reference IDs used or returned.
- `changed_files`: vault-relative file paths written by the tool.
- `warnings`: non-fatal issues the caller should surface.

Errors should use stable codes.

```json
{
  "ok": false,
  "error": {
    "code": "reference_not_found",
    "message": "No artifact found for reference thesis:missing."
  },
  "references": [],
  "changed_files": [],
  "warnings": []
}
```

Initial error codes:

- `vault_not_found`
- `vault_invalid`
- `reference_not_found`
- `schema_invalid`
- `write_conflict`
- `unsafe_write`
- `permission_denied`
- `invalid_input`

## Tool Groups

The v0.1 MCP surface has five groups:

- Vault lifecycle
- Reference reading
- Valuation reading
- Context building
- Run and proposal writing

## Core Tools

### `init_vault`

Purpose:

Create the required v0.1 vault folders and starter files.

Writes:

- Required folders from the vault contract.
- `book/current.json` if requested.
- `index/references.json`.

Input:

```json
{
  "base_currency": "USD",
  "create_empty_book": true
}
```

Output data:

```json
{
  "vault_initialized": true,
  "created_folders": ["book", "snapshots", "runs"],
  "created_files": ["book/current.json", "index/references.json"]
}
```

Safety:

- Should refuse to overwrite an existing vault unless an explicit overwrite option is provided.
- Should not create sample investment data in a real user vault.

### `validate_vault`

Purpose:

Check whether the configured vault follows the v0.1 contract.

Reads:

- All canonical vault files.
- The generated reference index if present.

Input:

```json
{
  "include_warnings": true
}
```

Output data:

```json
{
  "valid": true,
  "schema_version": "0.1",
  "artifact_count": 12,
  "missing_required_folders": [],
  "invalid_files": []
}
```

Safety:

- Read-only.

### `rebuild_reference_index`

Purpose:

Rebuild `index/references.json` from canonical vault files.

Reads:

- `book/`
- `snapshots/`
- `runs/`
- `theses/`
- `decisions/`
- `reviews/`
- `sources/`
- `proposals/`

Writes:

- `index/references.json`

Input:

```json
{
  "include_archived": true
}
```

Output data:

```json
{
  "reference_count": 12,
  "index_path": "index/references.json"
}
```

Safety:

- Only writes the generated index.
- Should not mutate canonical artifacts.

### `get_book`

Purpose:

Return the current book in compact structured form.

Reads:

- `book/current.json`

Input:

```json
{
  "include_positions": true,
  "include_cash": true
}
```

Output data:

```json
{
  "book_ref": "book:current",
  "as_of": "2026-05-15",
  "base_currency": "USD",
  "positions": [
    {
      "id": "position:aapl",
      "symbol": "AAPL",
      "quantity": 12,
      "thesis_ref": "thesis:aapl"
    }
  ],
  "cash": [
    {
      "currency": "USD",
      "amount": 5000
    }
  ]
}
```

Safety:

- Read-only.

### `update_book`

Purpose:

Record or update the canonical book. Positions are upserted by `symbol`
unless an explicit `id` is given; supplied optional fields are merged into
any existing position. `cash`, when provided, replaces the cash list.

Writes:

- `book/current.json`
- `index/references.json`

Input:

```json
{
  "positions": [
    {
      "symbol": "BTC",
      "name": "Bitcoin",
      "asset_class": "crypto",
      "quantity": 0.5,
      "cost_basis": 30000
    }
  ],
  "cash": [{ "currency": "USD", "amount": 10000 }],
  "remove_symbols": [],
  "replace_positions": false,
  "as_of": "2026-05-16",
  "source": "manual",
  "notes": ""
}
```

Output data:

```json
{
  "book_ref": "book:current",
  "path": "book/current.json",
  "position_count": 1,
  "cash_currencies": ["USD"]
}
```

Safety:

- Writes the canonical book directly; this is the human "record the book" action.
- `replace_positions` clears existing positions before applying `positions`.
- Fails if `book/current.json` does not exist; run `init_vault` first.

### `list_references`

Purpose:

List known vault references with filters.

Reads:

- `index/references.json`
- Canonical files if the index is missing or stale.

Input:

```json
{
  "types": ["thesis", "decision", "proposal"],
  "statuses": ["accepted", "proposed"],
  "query": "btc",
  "limit": 50
}
```

Output data:

```json
{
  "references": [
    {
      "id": "thesis:btc",
      "type": "thesis",
      "title": "Bitcoin Scarcity And Monetary Optionality Thesis",
      "status": "accepted",
      "path": "theses/btc.md",
      "updated_at": "2026-05-15"
    }
  ]
}
```

Safety:

- Read-only unless the implementation chooses to rebuild a stale index. If it writes the index, it must report that in `changed_files`.

### `resolve_reference`

Purpose:

Resolve one or more reference IDs into artifact metadata and optionally content.

Reads:

- Files mapped by `index/references.json`.

Input:

```json
{
  "refs": ["thesis:btc", "decision:2026-05-15-hold-btc"],
  "include_content": true,
  "content_mode": "summary"
}
```

Allowed `content_mode` values:

- `metadata`
- `summary`
- `full`

Output data:

```json
{
  "artifacts": [
    {
      "id": "thesis:btc",
      "type": "thesis",
      "title": "Bitcoin Scarcity And Monetary Optionality Thesis",
      "status": "accepted",
      "path": "theses/btc.md",
      "content": "..."
    }
  ]
}
```

Safety:

- Read-only.
- `full` content should be used deliberately so context packs do not become noisy.

### `build_context_pack`

Purpose:

Build the explicit reference bundle for a Jawz Loop or other AI run.

Reads:

- `book/current.json`
- Accepted theses, decisions, reviews, sources, and selected prior runs.
- Reference index.

Input:

```json
{
  "question": "Review my current book and identify what changed.",
  "loop": "understand-book",
  "include": {
    "book": true,
    "latest_snapshot": true,
    "accepted_theses": true,
    "accepted_decisions": true,
    "recent_reviews": 2,
    "prior_runs": 1,
    "sources": []
  },
  "focus_refs": ["position:btc", "thesis:btc"]
}
```

Output data:

```json
{
  "context_pack": {
    "created_at": "2026-05-15T00:00:00Z",
    "question": "Review my current book and identify what changed.",
    "loop": "understand-book",
    "book_ref": "book:current",
    "snapshot_ref": "snapshot:2026-05-15",
    "thesis_refs": ["thesis:btc"],
    "decision_refs": ["decision:2026-05-15-hold-btc"],
    "review_refs": ["review:2026-W20"],
    "source_refs": [],
    "prior_run_refs": ["run:2026-05-15-jawz-understand-book"]
  },
  "context_text": "Compact human-readable context for the model..."
}
```

Safety:

- Read-only in v0.1.
- Context packs are generated on demand unless we later decide to persist them.

### `create_snapshot`

Purpose:

Create a dated snapshot from the current book.

Reads:

- `book/current.json`

Writes:

- `snapshots/YYYY-MM-DD.json`
- `index/references.json`

Input:

```json
{
  "snapshot_date": "2026-05-15",
  "market_values": [
    {
      "position_ref": "position:aapl",
      "market_price": 190,
      "market_value": 2280
    }
  ],
  "notes": "Snapshot before Jawz run."
}
```

Output data:

```json
{
  "snapshot_ref": "snapshot:2026-05-15",
  "path": "snapshots/2026-05-15.json"
}
```

Safety:

- Should refuse to overwrite an existing snapshot unless explicitly allowed.
- Should preserve the book exactly except for supplied market values.

### `generate_eom_report`

Purpose:

Generate the canonical End-of-Month report — the monthly performance point that
drives `get_performance`. Distinct from `create_snapshot`: snapshots are ad-hoc
and interim (the book lens); reports are one-per-month and canonical (the
performance lens). Position values come from supplied `market_values`,
otherwise from each position's `manual_value` (e.g. real estate). Idempotent
per month — re-running replaces that month's file (`overwrite` defaults true).

Reads:

- `book/current.json`

Writes:

- `reports/YYYY-MM.json`
- `index/references.json`

Input:

```json
{
  "period": "2026-05",
  "market_values": [
    {
      "position_ref": "position:aapl",
      "market_price": 195,
      "market_value": 2340
    }
  ],
  "notes": "May close."
}
```

`period` is optional (`YYYY-MM`); omitted means the current month. The report's
`snapshot_date` is set to the month-end date.

Output data:

```json
{
  "report_ref": "report:2026-05",
  "path": "reports/2026-05.json",
  "total_market_value": 41640
}
```

Safety:

- Preserves the book exactly except for supplied/manual market values.
- Monthly idempotent: overwriting the same month is expected, not an error.

### `get_valued_book`

Purpose:

Value the book against a snapshot (the latest by default): priced positions,
total NAV, per-factor weights, and the unpriced positions excluded from NAV.

Reads:

- `snapshots/YYYY-MM-DD.json`

Input:

```json
{
  "snapshot_ref": "snapshot:2026-05-18"
}
```

`snapshot_ref` is optional; omitted means the latest snapshot.

Output data:

- The `ValuedSnapshot` structure: `nav`, `cash_total`, `total`,
  `priced_positions`, `unpriced_positions`, `factor_weights`, counts.
- A `rendered` field — a constant, code-formatted text table. The same renderer
  backs the CLI, so the visual is identical across surfaces.

Safety:

- Read-only.
- Positions with no `market_value` are surfaced as unpriced, never silently
  dropped or guessed. This is how the accepted price-unreliable decision is
  honored.

### `diff_snapshots`

Purpose:

Compare two snapshots: per-position and per-factor change, plus NAV change.

Reads:

- two `snapshots/YYYY-MM-DD.json` files

Input:

```json
{
  "from_ref": "snapshot:2026-05-16",
  "to_ref": "snapshot:2026-05-18"
}
```

Output data:

- The `SnapshotDiff` structure: `from_nav`, `to_nav`, `nav_abs_change`,
  `nav_pct_change`, `position_changes`, `factor_changes`.
- A `rendered` field — a constant, code-formatted text table.

Safety:

- Read-only.

### `record_cashflow`

Purpose:

Append a deposit or withdrawal to the vault's cash-flow ledger. The ledger
feeds true (cash-flow-adjusted) period returns in `get_performance`.

Writes:

- `cashflows/ledger.json` — lazy-created on first call.

Input:

```json
{
  "date": "2026-05-17",
  "type": "deposit",
  "amount": 10000,
  "currency": "USD",
  "note": "wire from bank",
  "id": "cf-2026-05-17-001"
}
```

`currency` defaults to the ledger's `base_currency`. `id` is generated if
omitted (`cf-YYYY-MM-DD-NNN`).

Output data:

- The new `cashflow` entry, `ledger_path`, `entry_count`.

Safety:

- Append-only by convention. The MCP server does not delete entries.

### `get_cashflows`

Purpose:

Read the cash-flow ledger. Missing file returns an empty ledger.

Input: `{}`.

Output data:

- The full `CashflowLedger` — `base_currency`, `entries`.

Safety:

- Read-only.

### `get_performance`

Purpose:

Compute the performance series across every **End-of-Month report** (not interim
price snapshots) — total-value trend, per-period cash-flow-adjusted return (the
original Rumo_app formula:
`investment_return = end_value − start_value − net_cashflows`), and composition
history (factor weights over the series). "Value" here is total portfolio value
(priced positions + base-currency cash), so a deposit landing in cash nets out
cleanly. When no base-currency cash flows are recorded for a period, the period
falls back to raw value change and the rendered output states that explicitly.
Series-window totals subtract only in-window cash flows; lifetime totals
(capital invested to date) surface separately and do not affect series return.

Reads:

- every `reports/YYYY-MM.json`
- `cashflows/ledger.json` (if present)

Input: `{}`.

Output data:

- The `PerformanceSeries` structure: `points[]`, `periods[]`,
  `total_return_abs`, `total_return_pct`, `total_net_cashflows` (in-window),
  `any_cashflows_recorded`, plus optional `lifetime_net_cashflows`,
  `lifetime_entry_count`, `lifetime_first_date`, `lifetime_last_date`.
  Each period carries `from_value`/`to_value`/`value_abs_change`.
- A `rendered` field — a constant, code-formatted text block with the value
  trend, period returns, composition history, and a Capital-invested-to-date
  footer.

Safety:

- Read-only.

### `get_agenda`

Purpose:

The "what should I look at right now?" view. Aggregates proposals waiting on
the user (`proposed` + `needs_edits`), accepted decisions and theses that
ground future runs, recent run artifacts, and the latest NAV change (last
two snapshots). Pure aggregation over reference metadata plus a single
snapshot diff — no body parsing.

Reads:

- the reference index (or, equivalently, a fresh scan of canonical files)
- the two most-recent snapshots, if at least two exist

Input:

```json
{ "recent_runs_limit": 5 }
```

`recent_runs_limit` is optional (defaults to 5).

Output data:

- The `VaultAgenda` structure: `open_proposals[]`, `needs_edits_proposals[]`,
  `accepted_decisions[]`, `accepted_theses[]`, `recent_runs[]`,
  `latest_change`, plus counters.
- A `rendered` field — a constant text block grouped into *WAITING ON YOU*,
  *STANDING MEMORY*, *RECENT RUNS*, *LATEST CHANGE*.

Safety:

- Read-only.

### `create_run`

Purpose:

Persist a raw Jawz Loop or AI run artifact.

Writes:

- `runs/YYYY-MM-DD-loop-slug.md`
- `index/references.json`

Input:

```json
{
  "loop": "understand-book",
  "loop_version": "0.1.0",
  "title": "Jawz Understand Book Run",
  "prompt": "Review the current book.",
  "context_refs": ["book:current", "snapshot:2026-05-15", "thesis:btc"],
  "output": "The book is concentrated in BTC...",
  "output_refs": [],
  "tags": ["jawz-loop"]
}
```

Output data:

```json
{
  "run_ref": "run:2026-05-15-jawz-understand-book",
  "path": "runs/2026-05-15-jawz-understand-book.md"
}
```

Safety:

- Creates a `recorded` artifact.
- Does not make extracted claims canonical.

### `create_proposal`

Purpose:

Create a reviewable proposal from AI output or human input.

Writes:

- `proposals/YYYY-MM-DD-slug.md`
- `index/references.json`

Input:

```json
{
  "proposal_type": "thesis_update",
  "title": "Review BTC Concentration Risk",
  "target_refs": ["position:btc", "thesis:btc"],
  "created_by_run": "run:2026-05-15-jawz-understand-book",
  "proposal": "Add BTC concentration risk as an explicit review item.",
  "evidence": "BTC is the largest source of market value in the latest snapshot.",
  "suggested_action": "Define a target allocation range or maximum allocation.",
  "references": ["snapshot:2026-05-15", "thesis:btc"],
  "tags": ["risk", "concentration"]
}
```

Allowed `proposal_type` values for v0.1:

- `claim`
- `thesis_update`
- `decision`
- `review_item`
- `source_summary`
- `book_update`

Output data:

```json
{
  "proposal_ref": "proposal:2026-05-15-risk-balance",
  "status": "proposed",
  "path": "proposals/2026-05-15-risk-balance.md"
}
```

Safety:

- Always creates `status: proposed`.
- Should not mutate target artifacts.

### `review_proposal`

Purpose:

Record an explicit review decision for a proposal.

Reads:

- The proposal file.
- Target artifacts if the review action updates or creates them.

Writes:

- The proposal file status and review notes.
- Optional accepted artifact, such as a decision, thesis, review, or source.
- `index/references.json`

Input:

```json
{
  "proposal_ref": "proposal:2026-05-15-risk-balance",
  "decision": "accepted",
  "reviewed_by": "human",
  "review_notes": "Accepted as a weekly review item, not a trade instruction.",
  "promote_to": {
    "artifact_type": "decision",
    "title": "Hold BTC But Review Concentration",
    "body": "Hold BTC for now, but review concentration before adding exposure.",
    "decision_type": "hold",
    "references": ["position:btc", "thesis:btc"],
    "tags": ["portfolio-risk"]
  }
}
```

Allowed `decision` values:

- `accepted`
- `rejected`
- `needs_edits`
- `archived`

Output data:

```json
{
  "proposal_ref": "proposal:2026-05-15-risk-balance",
  "proposal_status": "accepted",
  "created_refs": ["decision:2026-05-15-hold-btc"],
  "updated_refs": ["proposal:2026-05-15-risk-balance"]
}
```

Safety:

- This is the main canonical-change tool.
- The client should require explicit user approval before calling it with `accepted`.
- The tool should preserve the original proposal history.
- Promotion is append-only in the first implementation: accepting a proposal can create a separate accepted artifact, but it does not rewrite existing accepted artifacts.

## Typed Proposal Helpers

These are optional convenience wrappers around `create_proposal`.

They can come later if generic `create_proposal` feels too abstract.

### `propose_claims`

Creates one or more `proposal_type: claim` proposals.

Useful when a run extracts factual or interpretive claims that should be reviewed before future use.

### `propose_thesis_update`

Creates a `proposal_type: thesis_update` proposal targeting one or more thesis refs.

Useful when a Jawz Loop suggests revising the user's active thesis.

### `propose_decision`

Creates a `proposal_type: decision` proposal.

Useful when an AI run suggests a decision record but the human has not accepted it yet.

## Minimal Jawz Loop Flow

The first vertical slice should use this sequence:

1. `validate_vault`
2. `get_book`
3. `build_context_pack`
4. AI runs the Jawz Loop outside Rumo.
5. `create_run`
6. `create_proposal`
7. `review_proposal`
8. `build_context_pack` again for the next run

The proof of value is the second context pack. It should clearly include accepted memory created from the first run.

## Safety Model

Read tools:

- `validate_vault`
- `get_book`
- `list_references`
- `resolve_reference`
- `build_context_pack`

Generated-write tools:

- `rebuild_reference_index`

Historical-write tools:

- `create_snapshot`
- `create_run`
- `create_proposal`

Canonical-change tools:

- `update_book`
- `review_proposal`

The implementation should treat canonical-change tools as higher risk than historical-write tools.

## Open Questions

- Should `create_snapshot` exist in the first MCP or should snapshots be a local-core command only?
- Should context packs be persisted with IDs like `context:2026-05-15-understand-book`?
- Should `review_proposal` edit target artifacts directly or create new replacement artifacts?
- Should tool names use `rumo_` prefixes for clients that display all tools globally?
- Should `book_update` proposals have a separate approval workflow from thesis and decision proposals?
