# Position Schema v0.2

Status: **accepted.** Supersedes the v0.1 `BookPosition` shape in
`vault-contract.md`.

## What changed

v0.1 buried classification in a freeform `tags` array — the loop guessed its
way through. The first fix invented a 14-segment Rumo taxonomy: worse — it
imposed a worldview, and 23 of 34 positions collapsed to one factor anyway.

Ch2 settled it. The Regime Fit run classified the entire book with Jawz's
factor framework and a 1–5 score — no Rumo schema, no taxonomy file. So
v0.2 is small:

> Rumo does not invent classification. It **aligns with Jawz** and
> **remembers what the loop concludes.**

## The model

> A position carries one durable classification — its **Jawz factor**.
> The regime-fit *score* and its reasoning are a **run output**, not a schema
> field — they change every regime and live in the Regime Fit run.

`score = factor × regime`. The factor is stable; the score is not.

## The position record

| Field | Type | Required | Notes |
|---|---|---|---|
| `id`, `symbol`, `name` | string | id + symbol | identity |
| `quantity`, `currency` | — | yes | size (fact) |
| `factor` | string — a Jawz factor id | recommended | the one classification; revisable |
| `asset_class` | string | no | convenience (crypto / equity / etf …) |
| `account` | string | no | custody — the loop uses it |
| `tax_wrapper` | `taxable \| pension` | no | Ch4 flagged this |
| `thesis_ref` | reference | no | link to the "why" |
| `cost_basis`, `acquired_at` | — | no | provenance |
| `status`, `tags` | — | no | system + escape hatch |

No `segment`, no `role`, no taxonomy file. Dropped.

## The one classification: `factor`

`factor` holds a **Jawz factor id** — the position's primary behavioral driver
(Jawz Axis B). Jawz owns this vocabulary; Rumo syncs it and never invents
it. The current Jawz Axis B enum, sourced from Jawz `seed-jawz-loop.mjs`
(not authored here):

```
crypto-beta · long-duration-growth · quality-growth · cyclical · defensive
commodity · rates-duration · cash-equivalent · speculative · thematic
```

**In code, `factor` is a free-form string — not a hard enum.** Rumo
validates only that it is a string. If Rumo hardcoded the enum it would go
stale the moment Jawz revised it — which is exactly what happened to this doc's
first (invented) placeholder list: it named factors Jawz does not have
(`energy`, `value`, `materials`, `financials`) and missed three it does
(`cyclical`, `defensive`, `thematic`). Jawz owns the list; Rumo stores
whatever the loop concludes.

The `factor` on a position is the **last accepted classification**. A loop may
propose a change; the user canonizes it — the same proposal pipeline as
everything else.

### `crypto-beta` is a known framework gap, not a verdict

Jawz Axis B is meant to be behavioral and asset-class-agnostic, but `crypto-beta`
is itself an asset class, not a driver — so all crypto collapses into it. This
is a gap in **Jawz's** framework, tracked on the Jawz side; it is not Rumo's
to fix. Rumo records `crypto-beta` faithfully and lets the Regime Fit run
report it as **unresolved** rather than scored. Rumo does not sub-classify
crypto by narrative — doing so would be inventing taxonomy, the exact failure
v0.2 exists to prevent.

## Fit is memory, not schema

Ch2's real output per position was `{ factor, score 1–5, one-line reason }`,
plus a book-level factor-weight table and an aggregate score (2.74). That is
already a **Regime Fit run artifact** — it is how Rumo stores runs. A
position's "fit history" is just its score read across successive Regime Fit
runs. Nothing extra to build; nothing stored on the position.

A Regime Fit run may record `score: unresolved` for a factor the framework
cannot yet resolve against the regime (e.g. `crypto-beta`) instead of forcing a
1–5. "Unresolved" is an honest run output, not a missing value.

## Migration — the 34 positions

- `factor` — assigned from Ch2's own output:
  - Every crypto position, the crypto ETF (`DAVV.DE`), and the crypto-exchange
    equity (`COIN`) → `crypto-beta`. Ch2 placed all of these in its ~55%
    crypto-beta cluster. Tag by driver, not by asset class.
  - `VVSM.DE`, `ARXK.DE`, `RKLB`, `TSLA`, `BGF-WORLD-TECH` → `long-duration-growth`.
  - `GOOGL` → `quality-growth`. `AKRBP.OL` → `commodity`. `T1EU.DE` → `cash-equivalent`.
  - `AKH.OL` — left unset. Ch2 could not price or score it; Rumo does not
    invent a factor the loop never concluded. A future run sets it.
- `pension` tag → `tax_wrapper: pension`; all others `taxable`.
- `account` — the imported vault book carries no account field; left unset
  pending a source that has it.
- score / reason — **not** copied onto positions; they belong to the Ch2 run.
- `role`, the old `category` / `theme`, the 14 segments — dropped.

## Resolved questions

1. **`factor` stored or re-derived?** Stored on the position, inherited and
   revisable via the proposal pipeline.
2. **Multi-factor positions?** One factor per position. Ch2 assigned one each;
   revisit only if a real case forces it.
3. **Factor list source?** Jawz, not this doc. `factor` is a free-form string
   in code; the enum above is a synced snapshot, not a Rumo-owned schema.
