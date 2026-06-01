# Rumo Vault Contract

Version: 0.1 draft

This document defines the first Rumo vault format. It is intentionally small, local-first, and file-native. The contract will evolve as real Jawz Loop workflows expose what the vault needs to remember.

## Purpose

A Rumo vault is the user-owned durable artifact that keeps the human and AI grounded in the same financial references.

The vault should answer:

- What was in the user's book?
- What context did the AI use?
- What did the AI produce?
- What claims, decisions, or thesis updates were proposed?
- What did the human accept, edit, or reject?
- What should future runs treat as grounding?

## Source Of Truth

The source of truth is the folder of files, not a hosted database.

Rules:

- Canonical artifacts live as Markdown or JSON files.
- Generated indexes can be rebuilt from canonical artifacts.
- AI output is preserved as a run artifact.
- AI-generated updates default to proposed status.
- Accepted records can ground future runs.
- Rejected records remain in history but should not ground future runs unless explicitly included.

## Folder Layout

Initial vault shape:

```text
rumo-vault/
  book/
    current.json
  snapshots/
    2026-05-15.json      # ad-hoc, interim price snapshots
  reports/
    2026-05.json         # canonical End-of-Month reports — drive performance
  cashflows/
    ledger.json          # optional, lazy — appears on first record_cashflow
  runs/
    2026-05-15-jawz-understand-book.md
  theses/
    btc.md
    aapl.md
  decisions/
    2026-05-15-hold-btc.md
  reviews/
    2026-W20-review.md
  sources/
    fed-may-2026.md
  proposals/
    2026-05-15-risk-balance.md
  workflows/
    review.md            # optional — runbooks describing canonical sequences
  index/
    references.json
```

Required folders for v0.1:

- `book/`
- `snapshots/`
- `reports/`
- `runs/`
- `theses/`
- `decisions/`
- `reviews/`
- `sources/`
- `proposals/`
- `index/`

## File Types

Use JSON when the artifact needs structured computation.

Use Markdown with YAML frontmatter when the artifact needs durable human-readable reasoning.

Initial split:

| Artifact | Format | Canonical |
| --- | --- | --- |
| Book | JSON | Yes |
| Position | JSON object inside book/snapshot | Yes |
| Snapshot | JSON | Yes |
| EoM Report | JSON | Yes |
| Run | Markdown | Yes |
| Thesis | Markdown | Yes |
| Decision | Markdown | Yes |
| Review | Markdown | Yes |
| Source | Markdown | Yes |
| Proposal | Markdown | Yes |
| Reference index | JSON | No, derived |

## Reference IDs

Every important artifact should have a stable reference ID.

Reference ID format:

```text
type:slug
```

Rules:

- Lowercase by default.
- Use kebab-case slugs.
- Use ISO dates for dated artifacts.
- Keep IDs stable even if titles change.
- Avoid embedding file paths in IDs.
- Important nested objects, such as positions, can have their own IDs.

Examples:

- `book:current`
- `position:aapl`
- `snapshot:2026-05-15`
- `report:2026-05`
- `run:2026-05-15-jawz-understand-book`
- `thesis:btc`
- `decision:2026-05-15-hold-btc`
- `review:2026-W20`
- `source:fed-may-2026`
- `proposal:2026-05-15-risk-balance`

## Status Model

Initial statuses:

- `draft`: created by human or tool, not ready to ground runs.
- `proposed`: created as a suggested change, usually by AI.
- `accepted`: approved as grounding for future runs.
- `rejected`: kept for history, excluded from default grounding.
- `needs_edits`: reviewed but not accepted; requires revision before it can ground future runs.
- `archived`: no longer active, kept for history.
- `recorded`: raw historical artifact, such as a run output.

Default grounding rules:

- Include `accepted` theses, decisions, reviews, sources, and proposals that have been promoted into accepted artifacts.
- Include `recorded` runs only when selected by the context builder or explicitly referenced.
- Exclude `proposed`, `draft`, `needs_edits`, `rejected`, and `archived` artifacts by default.

## Markdown Frontmatter

Markdown artifacts should include YAML frontmatter.

Required fields:

```yaml
schema: rumo.<artifact>.v1
id: <reference-id>
title: <human-readable title>
status: <status>
created_at: <ISO-8601 datetime or date>
updated_at: <ISO-8601 datetime or date>
references: []
```

Recommended fields:

```yaml
author: human | ai | imported | mixed
jawz_loop: <loop slug>
loop_version: <version>
source_url: <url>
tags: []
```

## JSON Artifact Fields

JSON artifacts should include:

```json
{
  "schema": "rumo.<artifact>.v1",
  "id": "<reference-id>",
  "created_at": "2026-05-15T00:00:00Z",
  "updated_at": "2026-05-15T00:00:00Z"
}
```

Dates should use ISO 8601. Currency should use ISO 4217 codes when applicable.

## Artifact Schemas

These schemas are intentionally descriptive rather than strict JSON Schema for now. The first implementation can turn them into validation rules.

### Book

Path: `book/current.json`

Purpose:

The user's current book as understood by Rumo.

Required fields:

- `schema`
- `id`
- `status`
- `as_of`
- `base_currency`
- `created_at`
- `updated_at`
- `positions`
- `cash`

Position fields (schema v0.2 — see `docs/position-schema-v0.2.md`):

- `id` — required
- `symbol` — required
- `quantity` — required
- `currency` — required
- `name`
- `factor` — the position's one durable classification: a Jawz factor id
  (Axis B). Free-form string; Jawz owns the vocabulary, Rumo never invents
  it. Recommended on every position.
- `asset_class`
- `account` — custody account / venue
- `tax_wrapper` — `taxable` or `pension`
- `cost_basis`
- `acquired_at`
- `thesis_ref`
- `status`
- `tags` — escape hatch only; not a classification surface

Notes:

- `book:current` is mutable.
- Dated snapshots preserve historical states.
- Positions can be referenced independently through IDs like `position:aapl`.
- The regime-fit *score* of a position is **not** a position field. It is a
  Regime Fit run output and lives in the run artifact.

### Snapshot

Path: `snapshots/YYYY-MM-DD.json`

Purpose:

A dated, **interim** record of the book at a point in time — typically written
after a price update (e.g. a Jawz price refresh). Snapshots are ad-hoc and can
be taken any number of times within a month. They feed `get_valued_book` and
`diff_snapshots`. They are **not** the performance dashboard's data source.

Required fields:

- `schema`
- `id`
- `status`
- `snapshot_date`
- `book_ref`
- `base_currency`
- `created_at`
- `updated_at`
- `positions`
- `cash`

Notes:

- Snapshots are append-only by convention.
- A snapshot can include market values if available.

### EoM Report

Path: `reports/YYYY-MM.json`

Purpose:

The **canonical monthly performance point** — one per calendar month. EoM
reports are the *only* artifact `get_performance` reads, so the performance
curve has exactly one clean point per month, independent of how many interim
price snapshots were taken. Distinct from snapshots in three ways:

- **Cadence**: one per month, not ad-hoc.
- **Role**: drives the performance dashboard; snapshots drive the book lens.
- **Date**: `snapshot_date` is the **month-end** date (e.g. `2026-05-31`), so
  cash-flow window comparisons against the full-date ledger line up correctly.

Generated by the `generate_eom_report` tool from `book/current.json`. Position
values come from supplied `market_values`, otherwise from each position's
`manual_value` (this is how manually-valued assets such as real estate stay in
the book and the report without a live price). Idempotent per month —
re-running replaces that month's file.

`schema`: `rumo.eom-report.v1`. Reports are snapshot-shaped (the same
valuation/diff code reads them), with these additions:

- `period` — `YYYY-MM`
- `source` — `generated` (default) or `moonshot-app-history` for imports
- `asset_classes` — `{ assetClass: marketValue }` rollup
- `total_market_value` — priced positions + base-currency cash

Imported/historical reports may be **aggregate-only**: `positions: []` with
`total_market_value` set. Valuation falls back to `total_market_value` when
there are no priced positions, so the historical curve renders without a
per-position breakdown.

The performance series tracks **total portfolio value** (priced positions +
base-currency cash) per point, not priced-NAV alone — a deposit that lands in
cash raises total value, so the cash-flow-adjusted return only nets out cleanly
when both sides use the same total.

### Cashflow Ledger

Path: `cashflows/ledger.json`

Purpose:

An append-only ledger of external cash flows — deposits into and withdrawals
from the portfolio. Feeds the cash-flow-adjusted period return computed by
`get_performance`. The ledger is **lazy**: the file does not exist until the
first `record_cashflow` call. A missing file is read as an empty ledger.

Required ledger fields:

- `schema` — `rumo.cashflows.v1`
- `base_currency`
- `entries`

Entry fields:

- `id` — stable identifier, e.g. `cf-2026-05-20-001`
- `date` — ISO date
- `type` — `deposit` or `withdrawal`
- `amount` — positive number; `type` indicates direction
- `currency` — ISO 4217 code

Optional entry fields:

- `note`
- `created_at`

Notes:

- Append-only by convention; entries are sorted by date then id when written.
- Trades and dividends are out of scope — they do not change NAV from the
  investment-performance perspective (they swap one asset for another or
  appear as price moves on already-held positions).
- v1 only entries in `base_currency` contribute to net-cashflow math. Other
  currencies are recorded but not (yet) converted.

### Run

Path: `runs/YYYY-MM-DD-loop-slug.md`

Purpose:

The durable record of a Jawz Loop or other AI framework run.

Required frontmatter:

- `schema`
- `id`
- `title`
- `status`
- `created_at`
- `updated_at`
- `jawz_loop`
- `loop_version`
- `context_refs`
- `output_refs`
- `references`

Recommended body sections:

- `## Prompt`
- `## Context Used`
- `## Output`
- `## Extracted Proposals`
- `## Follow-Up`

Notes:

- A run artifact preserves what happened.
- It does not automatically make AI claims canonical.

### Thesis

Path: `theses/<slug>.md`

Purpose:

The user's current accepted reasoning about an asset, theme, strategy, or risk.

Required frontmatter:

- `schema`
- `id`
- `title`
- `status`
- `created_at`
- `updated_at`
- `subject`
- `references`

Recommended body sections:

- `## Current Thesis`
- `## Why It Matters`
- `## Watch Items`
- `## Invalidation Signals`

### Decision

Path: `decisions/YYYY-MM-DD-slug.md`

Purpose:

A durable record of a decision made by the user.

Required frontmatter:

- `schema`
- `id`
- `title`
- `status`
- `created_at`
- `updated_at`
- `decision_date`
- `decision_type`
- `references`

Recommended body sections:

- `## Decision`
- `## Rationale`
- `## Alternatives Considered`
- `## Review Trigger`

### Review

Path: `reviews/YYYY-Www-review.md`

Purpose:

A periodic reflection on what changed, what was learned, and what should be revisited.

Required frontmatter:

- `schema`
- `id`
- `title`
- `status`
- `created_at`
- `updated_at`
- `period_start`
- `period_end`
- `references`

Recommended body sections:

- `## What Changed`
- `## What Held Up`
- `## What Needs Attention`
- `## Next Review`

### Source

Path: `sources/<slug>.md`

Purpose:

A source document or note that can ground future reasoning.

Required frontmatter:

- `schema`
- `id`
- `title`
- `status`
- `created_at`
- `updated_at`
- `source_type`
- `references`

Recommended fields:

- `source_url`
- `publisher`
- `published_at`

Recommended body sections:

- `## Summary`
- `## Relevant Notes`
- `## Linked Artifacts`

### Proposal

Path: `proposals/YYYY-MM-DD-slug.md`

Purpose:

A suggested change that needs human review.

Required frontmatter:

- `schema`
- `id`
- `title`
- `status`
- `created_at`
- `updated_at`
- `proposal_type`
- `target_refs`
- `created_by_run`
- `references`

Recommended body sections:

- `## Proposal`
- `## Evidence`
- `## Suggested Action`
- `## Review Notes`

Notes:

- Proposals should usually start as `proposed`.
- Accepting a proposal may create a thesis, decision, review, or source.
- The first implementation promotes proposals append-only and does not rewrite existing accepted artifacts.
- The original proposal should remain as history after review.

### Workflow Runbook

Path: `workflows/<slug>.md`

Purpose:

A runbook describing a canonical sequence of steps — price refresh, periodic
review, the decision pipeline. Workflows are **vault content, not code**: the
user can edit them, they version with the vault, and each user's process can
diverge. The conversational lens reads and follows them; a visual lens can
render them as checklists; the agenda suggests one based on state.

Required frontmatter:

- `schema` — `rumo.workflow.v1`
- `id` — `workflow:<slug>`
- `title`
- `status`
- `kind` — free string (e.g. `review`, `price-refresh`, `decision-pipeline`)
- `created_at`
- `updated_at`

Body convention: `## When to use`, `## Steps`, `## Notes`.

Notes:

- Optional and lazy — the `workflows/` folder need not exist.
- The agenda (`get_agenda`) lists available workflows and suggests a next one
  by matching state to known runbook ids (`workflow:decision-pipeline` when
  proposals are pending, `workflow:review` otherwise).

### Reference Index

Path: `index/references.json`

Purpose:

A generated lookup table that maps reference IDs to files and metadata.

Required fields:

- `schema`
- `generated_at`
- `references`

Reference entry fields:

- `id`
- `type`
- `title`
- `status`
- `path`
- `updated_at`

Notes:

- The index is derived and disposable.
- It should be rebuilt from canonical files.

## Context Packs

A context pack is the explicit bundle of references passed into a Jawz Loop or AI run.

Context packs may become files later. For v0.1, they can be generated on demand from accepted vault artifacts.

Expected fields:

- `book_ref`
- `snapshot_ref`
- `thesis_refs`
- `decision_refs`
- `review_refs`
- `source_refs`
- `prior_run_refs`
- `question`
- `created_at`

Rule:

Future AI runs should cite the context pack references they used.

## Write Policy

AI tools may:

- Read accepted references.
- Create run artifacts.
- Create proposed claims, decisions, thesis updates, and review items.
- Suggest source summaries.

AI tools should not silently:

- Change `book/current.json`.
- Mark proposals as accepted.
- Rewrite accepted theses or decisions.
- Delete or hide rejected records.

Human review or an explicit user command should be required for canonical changes.

## Migration Policy

The vault should include schema names in each artifact so future tools can migrate formats.

Initial rule:

- Never migrate silently.
- Preserve the original file or make migration changes reviewable.
- Keep old references resolvable whenever possible.

## Open Design Questions

- Should claims become standalone files or remain inside proposals/runs?
- Should context packs be persisted as files from day one?
- How much of `book/current.json` should be editable by AI with explicit user approval?
- Should accepted proposals be copied into target artifacts or linked from them?
- Should market data references live in `sources/`, `snapshots/`, or a separate generated cache?
