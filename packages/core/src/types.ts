export const VAULT_SCHEMA_VERSION = "0.1" as const;

export const REQUIRED_VAULT_FOLDERS = [
  "book",
  "snapshots",
  "reports",
  "runs",
  "theses",
  "decisions",
  "reviews",
  "sources",
  "proposals",
  "index"
] as const;

export type VaultFolder = (typeof REQUIRED_VAULT_FOLDERS)[number];

export type ArtifactStatus =
  | "draft"
  | "proposed"
  | "accepted"
  | "rejected"
  | "needs_edits"
  | "archived"
  | "recorded";

export type ArtifactType =
  | "book"
  | "position"
  | "snapshot"
  | "report"
  | "run"
  | "thesis"
  | "decision"
  | "review"
  | "source"
  | "proposal"
  | "workflow";

export interface ReferenceEntry {
  id: string;
  type: ArtifactType;
  title: string;
  status: ArtifactStatus;
  path: string;
  updated_at?: string;
  json_pointer?: string;
}

export interface ReferenceIndex {
  schema: "rumo.reference_index.v1";
  generated_at: string;
  references: ReferenceEntry[];
}

export interface BookCash {
  currency: string;
  amount: number;
}

/**
 * Tax treatment of the account holding a position.
 * See docs/position-schema-v0.2.md.
 */
export type TaxWrapper = "taxable" | "pension";

/**
 * Whether a position is part of the reallocatable (liquid) book or held as an
 * illiquid asset (NFTs, real estate, collectibles, private / pre-IPO). Only the
 * liquid sleeve is factored and passed to Jawz; illiquid assets count toward
 * total net worth but are excluded from factor weights and reallocation — you
 * cannot rebalance a flat or a 1/1 the way you trim a token. When unset, the
 * liquidity is derived from `asset_class` (see deriveLiquidity in valuation).
 */
export type Liquidity = "liquid" | "illiquid";

export interface BookPosition {
  id: string;
  status?: ArtifactStatus;
  symbol: string;
  name?: string;
  asset_class?: string;
  quantity: number;
  currency: string;
  /**
   * The position's one durable classification: a Jawz factor id (Axis B).
   * Free-form string by design — Jawz owns the vocabulary, Rumo never
   * invents it. See docs/position-schema-v0.2.md.
   */
  factor?: string;
  /**
   * Liquid (reallocatable, factored) vs illiquid (net-worth only). Defaults from
   * `asset_class` when unset — see deriveLiquidity. Only the liquid sleeve feeds
   * factor weights and Jawz.
   */
  liquidity?: Liquidity;
  /** Custody account / venue holding the position. */
  account?: string;
  /** Tax treatment of the holding account. */
  tax_wrapper?: TaxWrapper;
  cost_basis?: number;
  /** For unpriced assets (e.g. real estate): a manually-maintained value, carried into snapshots/reports as the position's value. */
  manual_value?: number;
  acquired_at?: string;
  thesis_ref?: string;
  tags?: string[];
}

export interface Book {
  schema: "rumo.book.v1";
  id: "book:current" | string;
  status?: ArtifactStatus;
  as_of: string;
  base_currency: string;
  source?: string;
  created_at?: string;
  updated_at?: string;
  positions: BookPosition[];
  cash: BookCash[];
  notes?: string;
}

/** A position inside a snapshot — a book position plus its priced values. */
export interface SnapshotPosition extends BookPosition {
  market_price?: number;
  market_value?: number;
}

/** A dated, optionally-priced record of the book. */
export interface Snapshot {
  schema: "rumo.snapshot.v1";
  id: string;
  status?: ArtifactStatus;
  snapshot_date: string;
  book_ref: string;
  base_currency: string;
  /**
   * FX rates as of this snapshot: currency code → value of 1 unit in
   * base_currency (e.g. { NOK: 0.1082, EUR: 1.1605 } for USD base). The base
   * currency is implicitly 1. Used to convert non-base cash into the NAV.
   */
  fx_rates?: Record<string, number>;
  created_at?: string;
  updated_at?: string;
  positions: SnapshotPosition[];
  cash: BookCash[];
  total_market_value?: number;
  notes?: string;
}

/** A position with its valuation resolved against a snapshot. */
export interface ValuedPosition {
  id: string;
  symbol: string;
  name?: string;
  factor?: string;
  /** Liquid (in the factored/investable book) vs illiquid (net-worth only). */
  liquidity?: Liquidity;
  quantity: number;
  market_price?: number;
  market_value?: number;
  /** Fraction of priced NAV. Undefined when the position is unpriced. */
  weight?: number;
  priced: boolean;
  /** Price/value at the previous snapshot (run), when comparable. */
  prev_market_price?: number;
  /** market_price − prev_market_price. */
  price_change_abs?: number;
  /** (market_price − prev_market_price) / prev_market_price. */
  price_change_pct?: number;
  /** market_value − prev_market_value. */
  value_change_abs?: number;
}

/** Aggregate market value and weight for one factor. */
export interface FactorWeight {
  factor: string;
  market_value: number;
  weight: number;
  position_count: number;
}

/** One cash holding converted to the base currency. */
export interface CashBreakdownEntry {
  currency: string;
  amount: number;
  /** amount × FX rate to base. Equals amount when already base currency. */
  base_value: number;
  /** True when a non-base currency had no FX rate, so it couldn't be counted. */
  uncounted?: boolean;
}

/** The book valued against a single snapshot. */
export interface ValuedSnapshot {
  snapshot_ref: string;
  snapshot_date: string;
  /** The prior snapshot (run) the per-position changes are measured against. */
  prev_snapshot_ref?: string;
  prev_snapshot_date?: string;
  base_currency: string;
  /** Sum of ALL priced position market values (investable_nav + illiquid_value). */
  nav: number;
  /**
   * Sum of LIQUID priced positions — the reallocatable book. This is the
   * denominator for factor weights and the figure passed to Jawz.
   */
  investable_nav: number;
  /**
   * Sum of ILLIQUID priced positions (NFTs, real estate, collectibles, …).
   * Counts toward total net worth but is excluded from factor weights.
   */
  illiquid_value: number;
  /** Count of priced illiquid positions. */
  illiquid_count: number;
  /** Cash converted to the base currency (all currencies, via snapshot FX rates). */
  cash_total: number;
  /** Per-currency cash breakdown (currency, amount, base-currency value). */
  cash_breakdown?: CashBreakdownEntry[];
  /** nav + cash_total. */
  total: number;
  priced_positions: ValuedPosition[];
  unpriced_positions: ValuedPosition[];
  factor_weights: FactorWeight[];
  priced_count: number;
  unpriced_count: number;
}

/** Change in one position between two snapshots. */
export interface PositionChange {
  id: string;
  symbol: string;
  factor?: string;
  from_value?: number;
  to_value?: number;
  /** to_value - from_value, when both snapshots priced the position. */
  abs_change?: number;
  /** (to_value - from_value) / from_value, when both are priced and from_value is non-zero. */
  pct_change?: number;
  status: "changed" | "new" | "removed" | "unpriced";
}

/** Change in one factor's aggregate value between two snapshots. */
export interface FactorChange {
  factor: string;
  from_value: number;
  to_value: number;
  abs_change: number;
  from_weight: number;
  to_weight: number;
}

/** The difference between two snapshots. */
export interface SnapshotDiff {
  from_ref: string;
  to_ref: string;
  from_date: string;
  to_date: string;
  from_nav: number;
  to_nav: number;
  nav_abs_change: number;
  /** Undefined when from_nav is zero. */
  nav_pct_change?: number;
  position_changes: PositionChange[];
  factor_changes: FactorChange[];
}

// --- Cash flow ledger (Phase 6) ---------------------------------------------

export type CashflowType = "deposit" | "withdrawal";

/** A single external cash flow into or out of the portfolio. */
export interface Cashflow {
  /** Stable id for the entry, e.g. `cf-2026-05-20-001`. */
  id: string;
  /** ISO date string (YYYY-MM-DD). */
  date: string;
  type: CashflowType;
  /** Positive number; `type` indicates direction. */
  amount: number;
  /** ISO 4217 code. v1 only entries in the base currency contribute to true-return math. */
  currency: string;
  note?: string;
  created_at?: string;
}

/** The append-only cash-flow ledger. Stored at `cashflows/ledger.json`. */
export interface CashflowLedger {
  schema: "rumo.cashflows.v1";
  base_currency: string;
  created_at?: string;
  updated_at?: string;
  entries: Cashflow[];
}

export interface RecordCashflowInput {
  date: string;
  type: CashflowType;
  amount: number;
  currency?: string;
  note?: string;
  /** Optional explicit id; otherwise generated as `cf-YYYY-MM-DD-NNN`. */
  id?: string;
  now?: Date;
}

export interface RecordCashflowResult {
  cashflow: Cashflow;
  ledger_path: string;
  entry_count: number;
}

// --- Performance series (Phase 6) -------------------------------------------

/** A snapshot reduced to the headline numbers needed for a series view. */
export interface PerformancePoint {
  snapshot_ref: string;
  snapshot_date: string;
  base_currency: string;
  nav: number;
  cash_total: number;
  total: number;
  factor_weights: FactorWeight[];
  priced_count: number;
  unpriced_count: number;
}

/** A single period between two consecutive performance points. */
export interface PerformancePeriod {
  from_ref: string;
  to_ref: string;
  from_date: string;
  to_date: string;
  /** Total portfolio value (priced positions + base-currency cash) at the start. */
  from_value: number;
  /** Total portfolio value at the end. */
  to_value: number;
  /** to_value - from_value. */
  value_abs_change: number;
  /** Sum of deposits minus withdrawals (in base currency) within (from_date, to_date]. */
  net_cashflows: number;
  /** to_value - from_value - net_cashflows — the cash-flow-adjusted (true) return. */
  investment_return: number;
  /** investment_return / from_value. Undefined when from_value is zero. */
  return_pct?: number;
  /** True if at least one base-currency cash flow fell in this period. False = raw value change. */
  cashflows_recorded: boolean;
}

/** The portfolio's performance across all snapshots, cash-flow adjusted. */
export interface PerformanceSeries {
  base_currency: string;
  points: PerformancePoint[];
  periods: PerformancePeriod[];
  /** Earliest and latest report dates in the series. */
  series_start_date?: string;
  series_end_date?: string;
  /** Series-window true return: last_value − first_value − in-window net cash flows. */
  total_return_abs: number;
  total_return_pct?: number;
  /** Net base-currency cash flows within (first_snapshot_date, last_snapshot_date]. */
  total_net_cashflows: number;
  /** True if any base-currency cash flow appears in the ledger (in or out of window). */
  any_cashflows_recorded: boolean;
  /**
   * Informational: net base-currency cash flows across the entire ledger
   * (including entries that pre-date or post-date the snapshot window).
   * Not used in series return math; surfaces capital invested to date.
   */
  lifetime_net_cashflows?: number;
  lifetime_entry_count?: number;
  lifetime_first_date?: string;
  lifetime_last_date?: string;
}

// --- Vault agenda (Phase 7) -------------------------------------------------

/** Headline of the change between the most recent two snapshots. */
export interface AgendaSnapshotChange {
  from_ref: string;
  to_ref: string;
  from_date: string;
  to_date: string;
  nav_abs_change: number;
  nav_pct_change?: number;
  top_mover_symbol?: string;
  top_mover_change?: number;
  top_mover_pct?: number;
}

/**
 * A "what should I look at right now" view over the vault.
 *
 * Pure aggregation — proposals waiting, standing memory, recent activity,
 * the last NAV move. No new compute, no parsing of artifact bodies in v1.
 */
export interface VaultAgenda {
  generated_at: string;

  /** Proposals in status `proposed`. */
  open_proposals: ReferenceEntry[];
  /** Proposals in status `needs_edits` — sent back, still awaiting revision. */
  needs_edits_proposals: ReferenceEntry[];

  /** Accepted artifacts that ground future runs. */
  accepted_decisions: ReferenceEntry[];
  accepted_theses: ReferenceEntry[];

  /** Most-recent runs first; capped by options.recent_runs_limit (default 5). */
  recent_runs: ReferenceEntry[];
  run_count: number;

  snapshot_count: number;
  latest_snapshot_ref?: string;
  latest_change?: AgendaSnapshotChange;

  /** Runbooks available in the vault (workflows/ folder). */
  available_workflows: ReferenceEntry[];
  /** A suggested next workflow given the current state, if one fits. */
  suggested_workflow_ref?: string;
  suggested_workflow_reason?: string;
}

export interface GetAgendaOptions {
  recent_runs_limit?: number;
  now?: Date;
}

export interface MarkdownArtifact {
  frontmatter: Record<string, unknown>;
  body: string;
  raw: string;
}

export interface ResolvedArtifact {
  reference: ReferenceEntry;
  content?: string;
  data?: unknown;
}

export type ContentMode = "metadata" | "summary" | "full";

export interface ResolveReferenceOptions {
  includeContent?: boolean;
  contentMode?: ContentMode;
}

export interface ListReferencesFilters {
  types?: ArtifactType[];
  statuses?: ArtifactStatus[];
  query?: string;
  limit?: number;
}

export interface ValidationIssue {
  code: string;
  message: string;
  path?: string;
  ref?: string;
}

export interface ValidationResult {
  valid: boolean;
  schema_version: typeof VAULT_SCHEMA_VERSION;
  artifact_count: number;
  missing_required_folders: string[];
  invalid_files: ValidationIssue[];
  warnings: ValidationIssue[];
  references: ReferenceEntry[];
}

export interface InitVaultOptions {
  baseCurrency?: string;
  createEmptyBook?: boolean;
  now?: Date;
  overwrite?: boolean;
}

export interface InitVaultResult {
  vault_initialized: boolean;
  created_folders: string[];
  created_files: string[];
}

export interface RebuildReferenceIndexResult {
  reference_count: number;
  index_path: string;
  index: ReferenceIndex;
}

export interface SnapshotMarketValue {
  position_ref: string;
  market_price?: number;
  market_value?: number;
}

export interface CreateSnapshotOptions {
  snapshotDate?: string;
  marketValues?: SnapshotMarketValue[];
  /** FX rates (currency → base multiplier) stored on the snapshot for cash conversion. */
  fxRates?: Record<string, number>;
  notes?: string;
  now?: Date;
  overwrite?: boolean;
}

export interface CreateSnapshotResult {
  snapshot_ref: string;
  path: string;
}

/**
 * An End-of-Month report — the canonical, monthly performance point.
 * Distinct from price snapshots (ad-hoc, interim). Stored in `reports/YYYY-MM.json`.
 * Historical/imported reports may be aggregate-only (no positions, just
 * `total_market_value` + `asset_classes`); native reports carry full positions.
 */
export interface GenerateEomReportOptions {
  /** YYYY-MM; defaults to the current month. */
  period?: string;
  marketValues?: SnapshotMarketValue[];
  /** FX rates (currency → base multiplier) stored on the report for cash conversion. */
  fxRates?: Record<string, number>;
  notes?: string;
  /** Provenance, e.g. "generated" (default) or "moonshot-app-history". */
  source?: string;
  /** Reports are idempotent per month — re-running replaces. Defaults to true. */
  overwrite?: boolean;
  now?: Date;
}

export interface GenerateEomReportResult {
  report_ref: string;
  path: string;
  total_market_value: number;
}

/**
 * Market/macro context captured at the last Jawz run — global liquidity, macro
 * regime, financial conditions, etc. Indicators are a free-form list by design:
 * Jawz owns the vocabulary, Rumo just records and shows what the run
 * produced. Stored at `context/latest.json`.
 */
export interface MarketContextIndicator {
  /** Stable key, e.g. "global_liquidity_g4". */
  key: string;
  /** Human label, e.g. "Global Liquidity (G4)". */
  label: string;
  value: string | number;
  unit?: string;
  /** Directional read, e.g. "draining", "stable", "rising". */
  trend?: string;
  as_of?: string;
  note?: string;
}

export interface MarketContext {
  schema: "rumo.market-context.v1";
  id: "context:latest" | string;
  /** Logical date the context describes (YYYY-MM-DD). */
  as_of?: string;
  /** When this context was written into the vault. */
  captured_at: string;
  /** When the book's prices were last refreshed (from the latest snapshot). */
  prices_updated_at?: string;
  /** Provenance, e.g. a Jawz run ref or tool list. */
  source?: string;
  /** Macro regime headline, e.g. "RED" / "GREEN" / "YELLOW". */
  regime?: string;
  /** Business-cycle quadrant, e.g. "SUMMER". */
  cycle?: string;
  /** One-line takeaway. */
  headline?: string;
  indicators: MarketContextIndicator[];
  notes?: string;
}

export interface RecordMarketContextInput {
  asOf?: string;
  source?: string;
  regime?: string;
  cycle?: string;
  headline?: string;
  indicators?: MarketContextIndicator[];
  notes?: string;
  now?: Date;
}

export interface RecordMarketContextResult {
  context_ref: string;
  path: string;
}

export interface UpdateBookPositionInput {
  symbol: string;
  id?: string;
  name?: string;
  asset_class?: string;
  quantity: number;
  currency?: string;
  factor?: string;
  /** Liquid (reallocatable, factored) vs illiquid. Defaults from asset_class when unset. */
  liquidity?: Liquidity;
  account?: string;
  tax_wrapper?: TaxWrapper;
  cost_basis?: number;
  /** For unpriced assets (e.g. real estate): a manually-maintained value, carried into snapshots/reports as the position's value. */
  manual_value?: number;
  acquired_at?: string;
  thesis_ref?: string;
  status?: ArtifactStatus;
  tags?: string[];
}

export interface UpdateBookOptions {
  positions?: UpdateBookPositionInput[];
  cash?: BookCash[];
  removeSymbols?: string[];
  replacePositions?: boolean;
  asOf?: string;
  source?: string;
  notes?: string;
  now?: Date;
}

export interface UpdateBookResult {
  book_ref: string;
  path: string;
  position_count: number;
  cash_currencies: string[];
}

export interface CreateRunOptions {
  loop: string;
  loopVersion: string;
  title: string;
  prompt: string;
  contextRefs: string[];
  output: string;
  outputRefs?: string[];
  tags?: string[];
  slug?: string;
  now?: Date;
  overwrite?: boolean;
}

export interface CreateRunResult {
  run_ref: string;
  path: string;
}

export type ProposalType =
  | "claim"
  | "thesis_update"
  | "decision"
  | "review_item"
  | "source_summary"
  | "book_update";

export interface CreateProposalOptions {
  proposalType: ProposalType;
  title: string;
  targetRefs: string[];
  createdByRun?: string;
  proposal: string;
  evidence?: string;
  suggestedAction?: string;
  reviewNotes?: string;
  references?: string[];
  tags?: string[];
  slug?: string;
  now?: Date;
  overwrite?: boolean;
}

export interface CreateProposalResult {
  proposal_ref: string;
  status: "proposed";
  path: string;
}

export interface BuildContextPackOptions {
  question: string;
  loop: string;
  include?: {
    book?: boolean;
    latestSnapshot?: boolean;
    acceptedTheses?: boolean;
    acceptedDecisions?: boolean;
    recentReviews?: number;
    priorRuns?: number;
    sources?: string[];
  };
  focusRefs?: string[];
  now?: Date;
}

export interface ContextPack {
  created_at: string;
  question: string;
  loop: string;
  book_ref?: string;
  snapshot_ref?: string;
  thesis_refs: string[];
  decision_refs: string[];
  review_refs: string[];
  source_refs: string[];
  prior_run_refs: string[];
  focus_refs: string[];
}

export interface BuildContextPackResult {
  context_pack: ContextPack;
  context_text: string;
  references: ReferenceEntry[];
}

export type ReviewProposalDecision =
  | "accepted"
  | "rejected"
  | "needs_edits"
  | "archived";

export interface ReviewProposalOptions {
  proposalRef: string;
  decision: ReviewProposalDecision;
  reviewedBy?: string;
  reviewNotes?: string;
  promoteTo?: PromoteProposalTarget;
  now?: Date;
}

export interface ReviewProposalResult {
  proposal_ref: string;
  proposal_status: ReviewProposalDecision;
  updated_refs: string[];
  created_refs: string[];
  changed_files: string[];
}

export type PromotableArtifactType =
  | "decision"
  | "thesis"
  | "review"
  | "source";

export interface PromoteProposalTarget {
  artifactType: PromotableArtifactType;
  title: string;
  body: string;
  slug?: string;
  references?: string[];
  tags?: string[];
  subject?: string;
  decisionType?: string;
  sourceType?: string;
  periodStart?: string;
  periodEnd?: string;
}
