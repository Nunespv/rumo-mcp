import fs from "node:fs/promises";
import path from "node:path";
import { parseMarkdownArtifact, getStringField, serializeMarkdownArtifact } from "./frontmatter.js";
import { RumoVaultError } from "./errors.js";
import { resolveVaultPath, slugFromFileName, slugify, stripLeadingDate, toVaultRelativePath } from "./path.js";
import { deriveLiquidity, diffSnapshots, valueSnapshot } from "./valuation.js";
import { buildAgenda } from "./agenda.js";
import { CASHFLOW_LEDGER_PATH, addCashflow, emptyLedger } from "./cashflow.js";
import { buildPerformanceSeries } from "./performance.js";
import {
  REQUIRED_VAULT_FOLDERS,
  VAULT_SCHEMA_VERSION,
  type ArtifactStatus,
  type ArtifactType,
  type BuildContextPackOptions,
  type BuildContextPackResult,
  type Book,
  type ContextPack,
  type CreateProposalOptions,
  type CreateProposalResult,
  type CreateRunOptions,
  type CreateRunResult,
  type CreateSnapshotOptions,
  type CreateSnapshotResult,
  type GenerateEomReportOptions,
  type GenerateEomReportResult,
  type BookPosition,
  type UpdateBookOptions,
  type UpdateBookResult,
  type InitVaultOptions,
  type InitVaultResult,
  type ListReferencesFilters,
  type MarkdownArtifact,
  type PromoteProposalTarget,
  type RebuildReferenceIndexResult,
  type ReferenceEntry,
  type ReferenceIndex,
  type ReviewProposalOptions,
  type ReviewProposalResult,
  type ResolvedArtifact,
  type ResolveReferenceOptions,
  type CashflowLedger,
  type GetAgendaOptions,
  type MarketContext,
  type RecordMarketContextInput,
  type RecordMarketContextResult,
  type PerformanceSeries,
  type RecordCashflowInput,
  type RecordCashflowResult,
  type Snapshot,
  type SnapshotDiff,
  type ValuedSnapshot,
  type VaultAgenda,
  type ValidationIssue,
  type ValidationResult
} from "./types.js";

const MARKDOWN_ARTIFACT_DIRS: Record<string, ArtifactType> = {
  runs: "run",
  theses: "thesis",
  decisions: "decision",
  reviews: "review",
  sources: "source",
  proposals: "proposal",
  workflows: "workflow"
};

/** Where End-of-Month reports live. One file per month: `reports/YYYY-MM.json`. */
const REPORTS_DIR = "reports";

/** Singleton market/macro context from the last Jawz run. Lazy artifact. */
const MARKET_CONTEXT_PATH = "context/latest.json";

export async function initVault(vaultPath: string, options: InitVaultOptions = {}): Promise<InitVaultResult> {
  const now = options.now ?? new Date();
  const createdFolders: string[] = [];
  const createdFiles: string[] = [];

  await fs.mkdir(vaultPath, { recursive: true });

  for (const folder of REQUIRED_VAULT_FOLDERS) {
    const folderPath = resolveVaultPath(vaultPath, folder);
    const existed = await exists(folderPath);
    await fs.mkdir(folderPath, { recursive: true });

    if (!existed) {
      createdFolders.push(folder);
    }
  }

  if (options.createEmptyBook ?? true) {
    const bookPath = resolveVaultPath(vaultPath, "book/current.json");
    const bookExists = await exists(bookPath);

    if (bookExists && !options.overwrite) {
      throw new RumoVaultError(
        "write_conflict",
        "Refusing to overwrite existing book/current.json.",
        { path: "book/current.json" }
      );
    }

    if (!bookExists || options.overwrite) {
      const timestamp = now.toISOString();
      const book: Book = {
        schema: "rumo.book.v1",
        id: "book:current",
        status: "accepted",
        as_of: timestamp.slice(0, 10),
        base_currency: options.baseCurrency ?? "USD",
        source: "manual",
        created_at: timestamp,
        updated_at: timestamp,
        positions: [],
        cash: []
      };

      await writeJson(bookPath, book);
      createdFiles.push("book/current.json");
    }
  }

  const indexPath = resolveVaultPath(vaultPath, "index/references.json");
  const indexExists = await exists(indexPath);

  if (!indexExists || options.overwrite) {
    const index = await buildReferenceIndex(vaultPath, now);
    await writeJson(indexPath, index);
    createdFiles.push("index/references.json");
  }

  return {
    vault_initialized: true,
    created_folders: createdFolders,
    created_files: createdFiles
  };
}

export async function validateVault(vaultPath: string): Promise<ValidationResult> {
  const missingRequiredFolders: string[] = [];
  const invalidFiles: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!(await exists(vaultPath))) {
    return {
      valid: false,
      schema_version: VAULT_SCHEMA_VERSION,
      artifact_count: 0,
      missing_required_folders: [...REQUIRED_VAULT_FOLDERS],
      invalid_files: [
        {
          code: "vault_not_found",
          message: `Vault path does not exist: ${vaultPath}`,
          path: vaultPath
        }
      ],
      warnings,
      references: []
    };
  }

  for (const folder of REQUIRED_VAULT_FOLDERS) {
    if (!(await exists(resolveVaultPath(vaultPath, folder)))) {
      missingRequiredFolders.push(folder);
    }
  }

  let references: ReferenceEntry[] = [];

  try {
    references = (await buildReferenceIndex(vaultPath)).references;
  } catch (error) {
    if (error instanceof RumoVaultError) {
      const issue: ValidationIssue = {
        code: error.code,
        message: error.message
      };

      if (error.path) {
        issue.path = error.path;
      }

      if (error.ref) {
        issue.ref = error.ref;
      }

      invalidFiles.push(issue);
    } else {
      invalidFiles.push({
        code: "vault_invalid",
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  const seenRefs = new Set<string>();
  for (const reference of references) {
    if (seenRefs.has(reference.id)) {
      invalidFiles.push({
        code: "duplicate_reference",
        message: `Duplicate reference ID found: ${reference.id}`,
        ref: reference.id
      });
    }
    seenRefs.add(reference.id);
  }

  if (!(await exists(resolveVaultPath(vaultPath, "book/current.json")))) {
    warnings.push({
      code: "book_missing",
      message: "Vault does not contain book/current.json.",
      path: "book/current.json"
    });
  }

  return {
    valid: missingRequiredFolders.length === 0 && invalidFiles.length === 0,
    schema_version: VAULT_SCHEMA_VERSION,
    artifact_count: references.length,
    missing_required_folders: missingRequiredFolders,
    invalid_files: invalidFiles,
    warnings,
    references
  };
}

export async function getBook(vaultPath: string): Promise<Book> {
  return readJson<Book>(resolveVaultPath(vaultPath, "book/current.json"));
}

/** Read a snapshot by ref (`snapshot:DATE` or `DATE`); defaults to the latest. */
export async function getSnapshot(vaultPath: string, snapshotRef?: string): Promise<Snapshot> {
  let snapshotDate: string;

  if (snapshotRef) {
    snapshotDate = snapshotRef.startsWith("snapshot:")
      ? snapshotRef.slice("snapshot:".length)
      : snapshotRef;
  } else {
    const latest = (await snapshotReferences(vaultPath))
      .map((reference) => reference.id)
      .sort((left, right) => right.localeCompare(left))[0];
    if (latest === undefined) {
      throw new RumoVaultError("reference_not_found", "Vault contains no snapshots.");
    }
    snapshotDate = latest.slice("snapshot:".length);
  }

  const snapshotPath = `snapshots/${snapshotDate}.json`;
  const absolutePath = resolveVaultPath(vaultPath, snapshotPath);

  if (!(await exists(absolutePath))) {
    throw new RumoVaultError(
      "reference_not_found",
      `Snapshot not found: ${snapshotRef ?? snapshotDate}`,
      { path: snapshotPath }
    );
  }

  return readJson<Snapshot>(absolutePath);
}

/**
 * Value the book against a snapshot (latest by default): NAV, factor weights,
 * and — when a prior snapshot exists — the per-position price/value change
 * since that previous run.
 */
export async function getValuedBook(
  vaultPath: string,
  snapshotRef?: string
): Promise<ValuedSnapshot> {
  const snapshot = await getSnapshot(vaultPath, snapshotRef);
  const valued = valueSnapshot(snapshot);

  // Find the snapshot immediately before this one (the previous run) and attach
  // per-position price/value deltas so the book can show run-over-run variation.
  const ids = (await snapshotReferences(vaultPath))
    .map((reference) => reference.id)
    .sort((left, right) => left.localeCompare(right));
  const currentIndex = ids.indexOf(snapshot.id);
  if (currentIndex > 0) {
    const previous = await getSnapshot(vaultPath, ids[currentIndex - 1]!);
    const previousById = new Map(previous.positions.map((position) => [position.id, position]));
    valued.prev_snapshot_ref = previous.id;
    valued.prev_snapshot_date = previous.snapshot_date;

    for (const position of valued.priced_positions) {
      const prior = previousById.get(position.id);
      if (!prior) {
        continue;
      }
      if (typeof prior.market_price === "number" && typeof position.market_price === "number") {
        position.prev_market_price = prior.market_price;
        position.price_change_abs = Math.round((position.market_price - prior.market_price) * 100) / 100;
        if (prior.market_price !== 0) {
          position.price_change_pct =
            Math.round(((position.market_price - prior.market_price) / prior.market_price) * 10000) / 10000;
        }
      }
      if (typeof prior.market_value === "number" && typeof position.market_value === "number") {
        position.value_change_abs = Math.round((position.market_value - prior.market_value) * 100) / 100;
      }
    }
  }

  return valued;
}

/** Diff two snapshots: per-position and per-factor change, NAV change. */
export async function getSnapshotDiff(
  vaultPath: string,
  fromRef: string,
  toRef: string
): Promise<SnapshotDiff> {
  const [fromSnapshot, toSnapshot] = await Promise.all([
    getSnapshot(vaultPath, fromRef),
    getSnapshot(vaultPath, toRef)
  ]);
  return diffSnapshots(fromSnapshot, toSnapshot);
}

/**
 * Read the cash-flow ledger. Missing file returns an empty ledger keyed to the
 * book's base currency — the ledger is a lazy artifact.
 */
export async function getCashflows(vaultPath: string): Promise<CashflowLedger> {
  const absolutePath = resolveVaultPath(vaultPath, CASHFLOW_LEDGER_PATH);
  if (!(await exists(absolutePath))) {
    let baseCurrency = "USD";
    try {
      const book = await getBook(vaultPath);
      baseCurrency = book.base_currency;
    } catch {
      // No book yet — fine, fall back to USD.
    }
    return emptyLedger(baseCurrency);
  }
  return readJson<CashflowLedger>(absolutePath);
}

/**
 * Read the market/macro context captured at the last Jawz run. Lazy: returns
 * undefined when no context has been recorded yet.
 */
export async function getMarketContext(vaultPath: string): Promise<MarketContext | undefined> {
  const absolutePath = resolveVaultPath(vaultPath, MARKET_CONTEXT_PATH);
  if (!(await exists(absolutePath))) {
    return undefined;
  }
  return readJson<MarketContext>(absolutePath);
}

/**
 * Record the market/macro context (global liquidity, regime, financial
 * conditions, …) from the latest Jawz run. Stamps `prices_updated_at` from the
 * latest price snapshot automatically, so the panel can show when prices were
 * last refreshed alongside the macro read. Overwrites the singleton.
 */
export async function recordMarketContext(
  vaultPath: string,
  input: RecordMarketContextInput = {}
): Promise<RecordMarketContextResult> {
  const now = input.now ?? new Date();
  const timestamp = now.toISOString();

  // Last price update = the most recent snapshot's timestamp.
  let pricesUpdatedAt: string | undefined;
  try {
    const latest = await getSnapshot(vaultPath);
    pricesUpdatedAt = latest.updated_at ?? latest.created_at ?? latest.snapshot_date;
  } catch {
    // No snapshots yet — leave prices_updated_at unset.
  }

  const context: Record<string, unknown> = {
    schema: "rumo.market-context.v1",
    id: "context:latest",
    as_of: input.asOf ?? timestamp.slice(0, 10),
    captured_at: timestamp,
    indicators: input.indicators ?? []
  };

  if (pricesUpdatedAt !== undefined) context.prices_updated_at = pricesUpdatedAt;
  if (input.source !== undefined) context.source = input.source;
  if (input.regime !== undefined) context.regime = input.regime;
  if (input.cycle !== undefined) context.cycle = input.cycle;
  if (input.headline !== undefined) context.headline = input.headline;
  if (input.notes !== undefined) context.notes = input.notes;

  const absolutePath = resolveVaultPath(vaultPath, MARKET_CONTEXT_PATH);
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await writeJson(absolutePath, context);

  return { context_ref: "context:latest", path: MARKET_CONTEXT_PATH };
}

/** Append a cash-flow entry; creates the ledger file on first write. */
export async function recordCashflow(
  vaultPath: string,
  input: RecordCashflowInput
): Promise<RecordCashflowResult> {
  const ledger = await getCashflows(vaultPath);
  const { ledger: updated, entry } = addCashflow(ledger, input);
  const absolutePath = resolveVaultPath(vaultPath, CASHFLOW_LEDGER_PATH);
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await writeJson(absolutePath, updated);
  return {
    cashflow: entry,
    ledger_path: CASHFLOW_LEDGER_PATH,
    entry_count: updated.entries.length
  };
}

/**
 * Build the standing vault agenda — proposals waiting, accepted memory,
 * recent runs, last NAV move. Phase 7 v1: aggregation over reference metadata
 * plus an optional latest-snapshot diff. No body parsing yet.
 */
export async function getAgenda(
  vaultPath: string,
  options: GetAgendaOptions = {}
): Promise<VaultAgenda> {
  const references = await listReferences(vaultPath, {});

  const snapshotRefs = references
    .filter((reference) => reference.type === "snapshot")
    .sort((left, right) => right.id.localeCompare(left.id));

  let latestDiff: SnapshotDiff | undefined;
  if (snapshotRefs.length >= 2) {
    const latest = snapshotRefs[0]!;
    const prior = snapshotRefs[1]!;
    latestDiff = await getSnapshotDiff(vaultPath, prior.id, latest.id);
  }

  return buildAgenda(references, latestDiff, options);
}

/**
 * Read every End-of-Month report, oldest first.
 *
 * Reports are the canonical monthly performance points (distinct from ad-hoc
 * price snapshots). One file per month: `reports/YYYY-MM.json`. Sorted by
 * `snapshot_date` (month-end), which is what the performance window logic keys
 * on against the full-date cash-flow ledger.
 */
export async function getReports(vaultPath: string): Promise<Snapshot[]> {
  const reportsPath = resolveVaultPath(vaultPath, REPORTS_DIR);
  const files = await listFiles(reportsPath, ".json");
  const reports: Snapshot[] = [];
  for (const filePath of files) {
    reports.push(await readJson<Snapshot>(filePath));
  }
  return reports.sort((left, right) => left.snapshot_date.localeCompare(right.snapshot_date));
}

/**
 * Compute the full performance series: NAV across every End-of-Month report,
 * per-period cash-flow-adjusted return, composition history.
 *
 * The dashboard is driven by monthly reports, not interim price snapshots —
 * one canonical point per month keeps the return windows clean.
 */
export async function getPerformance(vaultPath: string): Promise<PerformanceSeries> {
  const reports = await getReports(vaultPath);
  const ledger = await getCashflows(vaultPath);
  return buildPerformanceSeries(reports, ledger);
}

/** Last calendar day of a `YYYY-MM` period, as `YYYY-MM-DD` (UTC). */
function monthEndDate(period: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) {
    throw new RumoVaultError(
      "invalid_input",
      `EoM report period must be YYYY-MM, got: ${period}`
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    throw new RumoVaultError("invalid_input", `EoM report month out of range: ${period}`);
  }
  // Day 0 of the next month = last day of this month. `month` is 1-based, so
  // Date.UTC(year, month, 0) lands on the final day of the requested month.
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/**
 * Generate an End-of-Month report from the current book — the monthly,
 * canonical performance point that drives the dashboard.
 *
 * Values come from `marketValues` when supplied, otherwise from a position's
 * `manual_value` (e.g. real estate). The report is stored as a snapshot-shaped
 * JSON object so the same valuation/diff/performance code reads it unchanged.
 * Reports are idempotent per month: re-running replaces (overwrite defaults
 * true).
 */
export async function generateEomReport(
  vaultPath: string,
  options: GenerateEomReportOptions = {}
): Promise<GenerateEomReportResult> {
  const now = options.now ?? new Date();
  const timestamp = now.toISOString();
  const period = options.period ?? timestamp.slice(0, 7);
  const snapshotDate = monthEndDate(period);
  const reportRef = `report:${period}`;
  const reportPath = `${REPORTS_DIR}/${period}.json`;
  const absolutePath = resolveVaultPath(vaultPath, reportPath);

  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await assertWritableNewFile(absolutePath, reportPath, options.overwrite ?? true);

  const book = await getBook(vaultPath);
  const marketValuesByPosition = new Map(
    (options.marketValues ?? []).map((marketValue) => [marketValue.position_ref, marketValue])
  );

  const reportPositions = book.positions.map((position) => {
    const marketValue = marketValuesByPosition.get(position.id);
    const reportPosition: Record<string, unknown> = { ...position };

    if (marketValue?.market_price !== undefined) {
      reportPosition.market_price = marketValue.market_price;
    }

    if (marketValue?.market_value !== undefined) {
      reportPosition.market_value = marketValue.market_value;
    } else if (typeof position.manual_value === "number") {
      // Unpriced-but-tracked assets (real estate) carry a manual value.
      reportPosition.market_value = position.manual_value;
    }

    return reportPosition;
  });

  const totalPositionMarketValue = reportPositions.reduce((sum, position) => {
    return sum + (typeof position.market_value === "number" ? position.market_value : 0);
  }, 0);

  const fxRates = options.fxRates ?? {};
  const totalCash = book.cash.reduce((sum, cash) => {
    const rate = cash.currency === book.base_currency ? 1 : fxRates[cash.currency] ?? 0;
    return sum + cash.amount * rate;
  }, 0);

  // Per-asset-class buckets, so historical/aggregate consumers have a breakdown
  // even when individual positions aren't surfaced.
  const assetClasses: Record<string, number> = {};
  for (const position of reportPositions) {
    if (typeof position.market_value !== "number") {
      continue;
    }
    const assetClass = typeof position.asset_class === "string" ? position.asset_class : "(unclassified)";
    assetClasses[assetClass] = (assetClasses[assetClass] ?? 0) + position.market_value;
  }

  const report: Record<string, unknown> = {
    schema: "rumo.eom-report.v1",
    id: reportRef,
    status: "accepted",
    period,
    snapshot_date: snapshotDate,
    book_ref: book.id,
    base_currency: book.base_currency,
    source: options.source ?? "generated",
    created_at: timestamp,
    updated_at: timestamp,
    positions: reportPositions,
    cash: book.cash,
    asset_classes: assetClasses,
    total_market_value: totalPositionMarketValue + totalCash
  };

  if (options.fxRates) {
    report.fx_rates = options.fxRates;
  }

  if (options.notes) {
    report.notes = options.notes;
  }

  await writeJson(absolutePath, report);
  await rebuildReferenceIndex(vaultPath, now);

  return {
    report_ref: reportRef,
    path: reportPath,
    total_market_value: totalPositionMarketValue + totalCash
  };
}

export async function createSnapshot(
  vaultPath: string,
  options: CreateSnapshotOptions = {}
): Promise<CreateSnapshotResult> {
  const now = options.now ?? new Date();
  const timestamp = now.toISOString();
  const snapshotDate = options.snapshotDate ?? timestamp.slice(0, 10);
  const snapshotRef = `snapshot:${snapshotDate}`;
  const snapshotPath = `snapshots/${snapshotDate}.json`;
  const absolutePath = resolveVaultPath(vaultPath, snapshotPath);

  await assertWritableNewFile(absolutePath, snapshotPath, options.overwrite ?? false);

  const book = await getBook(vaultPath);
  const marketValuesByPosition = new Map(
    (options.marketValues ?? []).map((marketValue) => [marketValue.position_ref, marketValue])
  );

  const snapshotPositions = book.positions.map((position) => {
    const marketValue = marketValuesByPosition.get(position.id);
    const snapshotPosition: Record<string, unknown> = {
      ...position
    };

    if (marketValue?.market_price !== undefined) {
      snapshotPosition.market_price = marketValue.market_price;
    }

    if (marketValue?.market_value !== undefined) {
      snapshotPosition.market_value = marketValue.market_value;
    } else if (typeof position.manual_value === "number") {
      // Unpriced-but-tracked assets (real estate) carry a manual value.
      snapshotPosition.market_value = position.manual_value;
    }

    return snapshotPosition;
  });

  const totalPositionMarketValue = snapshotPositions.reduce((sum, position) => {
    return sum + (typeof position.market_value === "number" ? position.market_value : 0);
  }, 0);

  const fxRates = options.fxRates ?? {};
  const totalCash = book.cash.reduce((sum, cash) => {
    const rate = cash.currency === book.base_currency ? 1 : fxRates[cash.currency] ?? 0;
    return sum + cash.amount * rate;
  }, 0);

  const snapshot: Record<string, unknown> = {
    schema: "rumo.snapshot.v1",
    id: snapshotRef,
    status: "accepted",
    snapshot_date: snapshotDate,
    book_ref: book.id,
    base_currency: book.base_currency,
    created_at: timestamp,
    updated_at: timestamp,
    positions: snapshotPositions,
    cash: book.cash
  };

  if (options.fxRates) {
    snapshot.fx_rates = options.fxRates;
  }

  if (totalPositionMarketValue > 0 || totalCash > 0) {
    snapshot.total_market_value = totalPositionMarketValue + totalCash;
  }

  if (options.notes) {
    snapshot.notes = options.notes;
  }

  await writeJson(absolutePath, snapshot);
  await rebuildReferenceIndex(vaultPath, now);

  return {
    snapshot_ref: snapshotRef,
    path: snapshotPath
  };
}

export async function updateBook(
  vaultPath: string,
  options: UpdateBookOptions = {}
): Promise<UpdateBookResult> {
  const now = options.now ?? new Date();
  const timestamp = now.toISOString();
  const bookPath = "book/current.json";
  const absolutePath = resolveVaultPath(vaultPath, bookPath);

  if (!(await exists(absolutePath))) {
    throw new RumoVaultError(
      "vault_invalid",
      "Vault does not contain book/current.json. Run init_vault first.",
      { path: bookPath }
    );
  }

  const book = await readJson<Book>(absolutePath);
  let positions: BookPosition[] = options.replacePositions ? [] : [...book.positions];

  if (options.removeSymbols?.length) {
    const removable = new Set(options.removeSymbols.map((symbol) => symbol.trim().toUpperCase()));
    positions = positions.filter((position) => !removable.has(position.symbol.toUpperCase()));
  }

  for (const input of options.positions ?? []) {
    const symbol = input.symbol.trim();

    if (!symbol) {
      throw new RumoVaultError("invalid_input", "Each book position requires a non-empty symbol.");
    }

    const id = input.id ?? findPositionId(positions, symbol) ?? `position:${slugify(symbol)}`;
    const existing = positions.find((position) => position.id === id);
    const merged: BookPosition = {
      ...existing,
      id,
      symbol,
      quantity: input.quantity,
      currency: input.currency ?? existing?.currency ?? book.base_currency
    };

    if (input.name !== undefined) {
      merged.name = input.name;
    }

    if (input.asset_class !== undefined) {
      merged.asset_class = input.asset_class;
    }

    if (input.factor !== undefined) {
      merged.factor = input.factor;
    }

    if (input.liquidity !== undefined) {
      merged.liquidity = input.liquidity;
    }

    // Persist an explicit liquidity so the book is self-describing: derive it
    // from asset_class when neither the caller nor the existing position set it.
    if (merged.liquidity === undefined) {
      merged.liquidity = deriveLiquidity(merged.asset_class);
    }

    if (input.account !== undefined) {
      merged.account = input.account;
    }

    if (input.tax_wrapper !== undefined) {
      merged.tax_wrapper = input.tax_wrapper;
    }

    if (input.cost_basis !== undefined) {
      merged.cost_basis = input.cost_basis;
    }

    if (input.manual_value !== undefined) {
      merged.manual_value = input.manual_value;
    }

    if (input.acquired_at !== undefined) {
      merged.acquired_at = input.acquired_at;
    }

    if (input.thesis_ref !== undefined) {
      merged.thesis_ref = input.thesis_ref;
    }

    if (input.status !== undefined) {
      merged.status = input.status;
    }

    if (input.tags !== undefined) {
      merged.tags = input.tags;
    }

    positions = existing
      ? positions.map((position) => (position.id === id ? merged : position))
      : [...positions, merged];
  }

  const updatedBook: Book = {
    ...book,
    positions,
    cash: options.cash ?? book.cash,
    as_of: options.asOf ?? timestamp.slice(0, 10),
    updated_at: timestamp
  };

  if (options.source !== undefined) {
    updatedBook.source = options.source;
  }

  if (options.notes !== undefined) {
    updatedBook.notes = options.notes;
  }

  await writeJson(absolutePath, updatedBook);
  await rebuildReferenceIndex(vaultPath, now);

  return {
    book_ref: updatedBook.id,
    path: bookPath,
    position_count: positions.length,
    cash_currencies: updatedBook.cash.map((entry) => entry.currency)
  };
}

function findPositionId(positions: BookPosition[], symbol: string): string | undefined {
  const target = symbol.toUpperCase();
  return positions.find((position) => position.symbol.toUpperCase() === target)?.id;
}

export async function createRun(vaultPath: string, options: CreateRunOptions): Promise<CreateRunResult> {
  const now = options.now ?? new Date();
  const timestamp = now.toISOString();
  const date = timestamp.slice(0, 10);
  const artifactSlug = stripLeadingDate(slugify(options.slug ?? options.loop));
  const runRef = `run:${date}-${artifactSlug}`;
  const runPath = `runs/${date}-${artifactSlug}.md`;
  const absolutePath = resolveVaultPath(vaultPath, runPath);

  await assertWritableNewFile(absolutePath, runPath, options.overwrite ?? false);

  const frontmatter: Record<string, unknown> = {
    schema: "rumo.run.v1",
    id: runRef,
    title: options.title,
    status: "recorded",
    created_at: timestamp,
    updated_at: timestamp,
    jawz_loop: options.loop,
    loop_version: options.loopVersion,
    context_refs: options.contextRefs,
    output_refs: options.outputRefs ?? [],
    references: uniqueStrings([...options.contextRefs, ...(options.outputRefs ?? [])])
  };

  if (options.tags?.length) {
    frontmatter.tags = options.tags;
  }

  const body = [
    section("Prompt", options.prompt),
    section("Context Used", bulletRefs(options.contextRefs)),
    section("Output", options.output),
    section("Extracted Proposals", bulletRefs(options.outputRefs ?? [])),
    section("Follow-Up", "")
  ].join("\n\n");

  await fs.writeFile(absolutePath, serializeMarkdownArtifact(frontmatter, body), "utf8");
  await rebuildReferenceIndex(vaultPath, now);

  return {
    run_ref: runRef,
    path: runPath
  };
}

export async function createProposal(
  vaultPath: string,
  options: CreateProposalOptions
): Promise<CreateProposalResult> {
  const now = options.now ?? new Date();
  const timestamp = now.toISOString();
  const date = timestamp.slice(0, 10);
  const artifactSlug = stripLeadingDate(slugify(options.slug ?? options.title));
  const proposalRef = `proposal:${date}-${artifactSlug}`;
  const proposalPath = `proposals/${date}-${artifactSlug}.md`;
  const absolutePath = resolveVaultPath(vaultPath, proposalPath);

  await assertWritableNewFile(absolutePath, proposalPath, options.overwrite ?? false);

  const references = uniqueStrings([
    ...(options.references ?? []),
    ...options.targetRefs,
    ...(options.createdByRun ? [options.createdByRun] : [])
  ]);

  const frontmatter: Record<string, unknown> = {
    schema: "rumo.proposal.v1",
    id: proposalRef,
    title: options.title,
    status: "proposed",
    created_at: timestamp,
    updated_at: timestamp,
    proposal_type: options.proposalType,
    target_refs: options.targetRefs,
    references
  };

  if (options.createdByRun) {
    frontmatter.created_by_run = options.createdByRun;
  }

  if (options.tags?.length) {
    frontmatter.tags = options.tags;
  }

  const body = [
    section("Proposal", options.proposal),
    section("Evidence", options.evidence ?? ""),
    section("Suggested Action", options.suggestedAction ?? ""),
    section("Review Notes", options.reviewNotes ?? "Awaiting human review.")
  ].join("\n\n");

  await fs.writeFile(absolutePath, serializeMarkdownArtifact(frontmatter, body), "utf8");
  await rebuildReferenceIndex(vaultPath, now);

  return {
    proposal_ref: proposalRef,
    status: "proposed",
    path: proposalPath
  };
}

export async function buildContextPack(
  vaultPath: string,
  options: BuildContextPackOptions
): Promise<BuildContextPackResult> {
  const now = options.now ?? new Date();
  const include = options.include ?? {};
  const allReferences = await listReferences(vaultPath);

  const book = include.book ?? true
    ? allReferences.find((reference) => reference.id === "book:current")
    : undefined;
  const latestSnapshot = include.latestSnapshot ?? true
    ? latestReference(allReferences, "snapshot", "accepted")
    : undefined;
  const thesisRefs = include.acceptedTheses ?? true
    ? referencesOfType(allReferences, "thesis", "accepted").map((reference) => reference.id)
    : [];
  const decisionRefs = include.acceptedDecisions ?? true
    ? referencesOfType(allReferences, "decision", "accepted").map((reference) => reference.id)
    : [];
  const reviewRefs = referencesOfType(allReferences, "review", "accepted")
    .slice(0, include.recentReviews ?? 0)
    .map((reference) => reference.id);
  const priorRunRefs = referencesOfType(allReferences, "run", "recorded")
    .slice(0, include.priorRuns ?? 0)
    .map((reference) => reference.id);
  const sourceRefs = include.sources ?? [];
  const focusRefs = options.focusRefs ?? [];

  const contextPack: ContextPack = {
    created_at: now.toISOString(),
    question: options.question,
    loop: options.loop,
    thesis_refs: thesisRefs,
    decision_refs: decisionRefs,
    review_refs: reviewRefs,
    source_refs: sourceRefs,
    prior_run_refs: priorRunRefs,
    focus_refs: focusRefs
  };

  if (book) {
    contextPack.book_ref = book.id;
  }

  if (latestSnapshot) {
    contextPack.snapshot_ref = latestSnapshot.id;
  }

  const includedIds = uniqueStrings([
    book?.id ?? "",
    latestSnapshot?.id ?? "",
    ...thesisRefs,
    ...decisionRefs,
    ...reviewRefs,
    ...sourceRefs,
    ...priorRunRefs,
    ...focusRefs
  ]);
  const includedReferences = includedIds
    .map((id) => allReferences.find((reference) => reference.id === id))
    .filter((reference): reference is NonNullable<typeof reference> => Boolean(reference));

  return {
    context_pack: contextPack,
    context_text: renderContextText(options.question, options.loop, includedReferences),
    references: includedReferences
  };
}

export async function reviewProposal(
  vaultPath: string,
  options: ReviewProposalOptions
): Promise<ReviewProposalResult> {
  const now = options.now ?? new Date();
  const timestamp = now.toISOString();
  const index = await buildReferenceIndex(vaultPath, now);
  const reference = index.references.find((entry) => entry.id === options.proposalRef);

  if (!reference || reference.type !== "proposal") {
    throw new RumoVaultError(
      "reference_not_found",
      `No proposal found for reference ${options.proposalRef}.`,
      { ref: options.proposalRef }
    );
  }

  const absolutePath = resolveVaultPath(vaultPath, reference.path);
  const raw = await fs.readFile(absolutePath, "utf8");
  const artifact = parseMarkdownArtifact(raw, reference.path);
  const createdRefs: string[] = [];
  const changedFiles = [reference.path];

  if (options.promoteTo && options.decision !== "accepted") {
    throw new RumoVaultError(
      "unsafe_write",
      "Proposal promotion is only allowed when the review decision is accepted.",
      { ref: options.proposalRef }
    );
  }

  if (options.promoteTo) {
    const promoted = await promoteProposal(vaultPath, {
      proposalRef: options.proposalRef,
      proposalTitle: reference.title,
      target: options.promoteTo,
      now
    });
    createdRefs.push(promoted.ref);
    changedFiles.push(promoted.path);
  }

  const frontmatter: Record<string, unknown> = {
    ...artifact.frontmatter,
    status: options.decision,
    updated_at: timestamp,
    reviewed_at: timestamp,
    review_decision: options.decision
  };

  if (options.reviewedBy) {
    frontmatter.reviewed_by = options.reviewedBy;
  }

  if (options.reviewNotes) {
    frontmatter.review_notes = options.reviewNotes;
  }

  if (createdRefs.length > 0) {
    frontmatter.promoted_refs = createdRefs;
  }

  const reviewBody = [
    artifact.body.trimEnd(),
    "",
    "## Review Decision",
    "",
    `Decision: ${options.decision}`,
    options.reviewedBy ? `Reviewed by: ${options.reviewedBy}` : undefined,
    `Reviewed at: ${timestamp}`,
    "",
    options.reviewNotes ?? "No review notes."
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");

  await fs.writeFile(absolutePath, serializeMarkdownArtifact(frontmatter, reviewBody), "utf8");
  await rebuildReferenceIndex(vaultPath, now);

  return {
    proposal_ref: options.proposalRef,
    proposal_status: options.decision,
    updated_refs: [options.proposalRef],
    created_refs: createdRefs,
    changed_files: changedFiles
  };
}

async function promoteProposal(
  vaultPath: string,
  options: {
    proposalRef: string;
    proposalTitle: string;
    target: PromoteProposalTarget;
    now: Date;
  }
): Promise<{ ref: string; path: string }> {
  const timestamp = options.now.toISOString();
  const date = timestamp.slice(0, 10);
  const targetSlug = stripLeadingDate(slugify(options.target.slug ?? options.target.title));
  const baseFrontmatter: Record<string, unknown> = {
    title: options.target.title,
    status: "accepted",
    created_at: timestamp,
    updated_at: timestamp,
    references: uniqueStrings([options.proposalRef, ...(options.target.references ?? [])]),
    promoted_from: options.proposalRef
  };

  if (options.target.tags?.length) {
    baseFrontmatter.tags = options.target.tags;
  }

  let promotedRef: string;
  let promotedPath: string;
  const frontmatter: Record<string, unknown> = { ...baseFrontmatter };

  switch (options.target.artifactType) {
    case "decision": {
      const slug = `${date}-${targetSlug}`;
      promotedRef = `decision:${slug}`;
      promotedPath = `decisions/${slug}.md`;
      frontmatter.schema = "rumo.decision.v1";
      frontmatter.id = promotedRef;
      frontmatter.decision_date = date;
      frontmatter.decision_type = options.target.decisionType ?? "record";
      break;
    }
    case "thesis": {
      promotedRef = `thesis:${targetSlug}`;
      promotedPath = `theses/${targetSlug}.md`;
      frontmatter.schema = "rumo.thesis.v1";
      frontmatter.id = promotedRef;
      frontmatter.subject = options.target.subject ?? options.target.title;
      break;
    }
    case "review": {
      const slug = `${date}-${targetSlug}`;
      promotedRef = `review:${slug}`;
      promotedPath = `reviews/${slug}.md`;
      frontmatter.schema = "rumo.review.v1";
      frontmatter.id = promotedRef;
      frontmatter.period_start = options.target.periodStart ?? date;
      frontmatter.period_end = options.target.periodEnd ?? date;
      break;
    }
    case "source": {
      promotedRef = `source:${targetSlug}`;
      promotedPath = `sources/${targetSlug}.md`;
      frontmatter.schema = "rumo.source.v1";
      frontmatter.id = promotedRef;
      frontmatter.source_type = options.target.sourceType ?? "note";
      break;
    }
  }

  const absolutePath = resolveVaultPath(vaultPath, promotedPath);
  await assertWritableNewFile(absolutePath, promotedPath, false);

  const body = [
    options.target.body,
    "",
    "## Promotion Source",
    "",
    `Promoted from \`${options.proposalRef}\` (${options.proposalTitle}).`
  ].join("\n");

  await fs.writeFile(absolutePath, serializeMarkdownArtifact(frontmatter, body), "utf8");

  return {
    ref: promotedRef,
    path: promotedPath
  };
}

export async function buildReferenceIndex(vaultPath: string, now = new Date()): Promise<ReferenceIndex> {
  const references: ReferenceEntry[] = [];
  const bookPath = resolveVaultPath(vaultPath, "book/current.json");

  if (await exists(bookPath)) {
    const book = await readJson<Book>(bookPath);
    references.push(bookReference(book));

    book.positions.forEach((position, index) => {
      const reference: ReferenceEntry = {
        id: position.id,
        type: "position",
        title: `${position.symbol} Position`,
        status: position.status ?? book.status ?? "accepted",
        path: "book/current.json",
        json_pointer: `/positions/${index}`
      };

      if (book.updated_at) {
        reference.updated_at = book.updated_at;
      }

      references.push(reference);
    });
  }

  references.push(...(await snapshotReferences(vaultPath)));
  references.push(...(await reportReferences(vaultPath)));

  for (const [directory, artifactType] of Object.entries(MARKDOWN_ARTIFACT_DIRS)) {
    references.push(...(await markdownReferences(vaultPath, directory, artifactType)));
  }

  return {
    schema: "rumo.reference_index.v1",
    generated_at: now.toISOString(),
    references: references.sort((left, right) => left.id.localeCompare(right.id))
  };
}

export async function rebuildReferenceIndex(vaultPath: string, now = new Date()): Promise<RebuildReferenceIndexResult> {
  const index = await buildReferenceIndex(vaultPath, now);
  const indexPath = resolveVaultPath(vaultPath, "index/references.json");

  await fs.mkdir(path.dirname(indexPath), { recursive: true });
  await writeJson(indexPath, index);

  return {
    reference_count: index.references.length,
    index_path: "index/references.json",
    index
  };
}

export async function listReferences(
  vaultPath: string,
  filters: ListReferencesFilters = {}
): Promise<ReferenceEntry[]> {
  const index = await buildReferenceIndex(vaultPath);
  const query = filters.query?.trim().toLowerCase();

  let references = index.references;

  if (filters.types?.length) {
    const types = new Set(filters.types);
    references = references.filter((reference) => types.has(reference.type));
  }

  if (filters.statuses?.length) {
    const statuses = new Set(filters.statuses);
    references = references.filter((reference) => statuses.has(reference.status));
  }

  if (query) {
    references = references.filter((reference) => {
      return (
        reference.id.toLowerCase().includes(query) ||
        reference.title.toLowerCase().includes(query)
      );
    });
  }

  return references.slice(0, filters.limit ?? references.length);
}

export async function resolveReference(
  vaultPath: string,
  ref: string,
  options: ResolveReferenceOptions = {}
): Promise<ResolvedArtifact> {
  const index = await buildReferenceIndex(vaultPath);
  const reference = index.references.find((entry) => entry.id === ref);

  if (!reference) {
    throw new RumoVaultError(
      "reference_not_found",
      `No artifact found for reference ${ref}.`,
      { ref }
    );
  }

  const resolvedPath = resolveVaultPath(vaultPath, reference.path);

  if (!options.includeContent || options.contentMode === "metadata") {
    return { reference };
  }

  if (reference.path.endsWith(".json")) {
    const data = await readJson<unknown>(resolvedPath);
    const selected = reference.json_pointer ? readJsonPointer(data, reference.json_pointer) : data;

    return {
      reference,
      data: selected,
      content: JSON.stringify(selected, null, 2)
    };
  }

  const raw = await fs.readFile(resolvedPath, "utf8");
  const markdown = parseMarkdownArtifact(raw, reference.path);
  const content = options.contentMode === "full" ? raw : summarizeMarkdown(markdown);

  return {
    reference,
    content
  };
}

async function snapshotReferences(vaultPath: string): Promise<ReferenceEntry[]> {
  const snapshotsPath = resolveVaultPath(vaultPath, "snapshots");
  const files = await listFiles(snapshotsPath, ".json");
  const references: ReferenceEntry[] = [];

  for (const filePath of files) {
    const snapshot = await readJson<Record<string, unknown>>(filePath);
    const relativePath = toVaultRelativePath(vaultPath, filePath);
    const id = stringOrDefault(snapshot.id, `snapshot:${slugFromFileName(filePath)}`);
    const snapshotDate = stringOrDefault(snapshot.snapshot_date, slugFromFileName(filePath));

    const reference: ReferenceEntry = {
      id,
      type: "snapshot",
      title: `Book Snapshot ${snapshotDate}`,
      status: statusOrDefault(snapshot.status, "accepted"),
      path: relativePath
    };

    const updatedAt = stringOrUndefined(snapshot.updated_at);
    if (updatedAt) {
      reference.updated_at = updatedAt;
    }

    references.push(reference);
  }

  return references;
}

async function reportReferences(vaultPath: string): Promise<ReferenceEntry[]> {
  const reportsPath = resolveVaultPath(vaultPath, REPORTS_DIR);
  const files = await listFiles(reportsPath, ".json");
  const references: ReferenceEntry[] = [];

  for (const filePath of files) {
    const report = await readJson<Record<string, unknown>>(filePath);
    const relativePath = toVaultRelativePath(vaultPath, filePath);
    const period = stringOrDefault(report.period, slugFromFileName(filePath));
    const id = stringOrDefault(report.id, `report:${period}`);

    const reference: ReferenceEntry = {
      id,
      type: "report",
      title: `EoM Report ${period}`,
      status: statusOrDefault(report.status, "accepted"),
      path: relativePath
    };

    const updatedAt = stringOrUndefined(report.updated_at);
    if (updatedAt) {
      reference.updated_at = updatedAt;
    }

    references.push(reference);
  }

  return references;
}

async function markdownReferences(
  vaultPath: string,
  directory: string,
  type: ArtifactType
): Promise<ReferenceEntry[]> {
  const directoryPath = resolveVaultPath(vaultPath, directory);
  const files = await listFiles(directoryPath, ".md");
  const references: ReferenceEntry[] = [];

  for (const filePath of files) {
    const relativePath = toVaultRelativePath(vaultPath, filePath);
    const raw = await fs.readFile(filePath, "utf8");
    const artifact = parseMarkdownArtifact(raw, relativePath);
    const id = getStringField(artifact.frontmatter, "id", relativePath);
    const title = getStringField(artifact.frontmatter, "title", relativePath);
    const status = statusOrDefault(artifact.frontmatter.status, "draft");

    const reference: ReferenceEntry = {
      id,
      type,
      title,
      status,
      path: relativePath
    };

    const updatedAt = stringOrUndefined(artifact.frontmatter.updated_at);
    if (updatedAt) {
      reference.updated_at = updatedAt;
    }

    references.push(reference);
  }

  return references;
}

function bookReference(book: Book): ReferenceEntry {
  const reference: ReferenceEntry = {
    id: book.id,
    type: "book",
    title: "Current Book",
    status: book.status ?? "accepted",
    path: "book/current.json"
  };

  if (book.updated_at) {
    reference.updated_at = book.updated_at;
  }

  return reference;
}

async function listFiles(directoryPath: string, extension: string): Promise<string[]> {
  if (!(await exists(directoryPath))) {
    return [];
  }

  const entries = await fs.readdir(directoryPath, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const entryPath = path.join(directoryPath, entry.name);

    if (entry.isDirectory()) {
      files.push(...(await listFiles(entryPath, extension)));
    } else if (entry.isFile() && entry.name.endsWith(extension)) {
      files.push(entryPath);
    }
  }

  return files.sort((left, right) => left.localeCompare(right));
}

async function readJson<T>(filePath: string): Promise<T> {
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw) as T;
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function assertWritableNewFile(
  absolutePath: string,
  relativePath: string,
  overwrite: boolean
): Promise<void> {
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });

  if ((await exists(absolutePath)) && !overwrite) {
    throw new RumoVaultError(
      "write_conflict",
      `Refusing to overwrite existing file: ${relativePath}`,
      { path: relativePath }
    );
  }
}

function statusOrDefault(value: unknown, fallback: ArtifactStatus): ArtifactStatus {
  const statuses = new Set<ArtifactStatus>([
    "draft",
    "proposed",
    "accepted",
    "rejected",
    "needs_edits",
    "archived",
    "recorded"
  ]);

  return typeof value === "string" && statuses.has(value as ArtifactStatus)
    ? (value as ArtifactStatus)
    : fallback;
}

function stringOrDefault(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function summarizeMarkdown(markdown: MarkdownArtifact): string {
  return markdown.body
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim()
    .slice(0, 2000);
}

function section(title: string, content: string): string {
  return `## ${title}\n\n${content.trim() || "None."}`;
}

function bulletRefs(refs: string[]): string {
  return refs.length ? refs.map((ref) => `- \`${ref}\``).join("\n") : "None.";
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

function readJsonPointer(data: unknown, pointer: string): unknown {
  if (!pointer.startsWith("/")) {
    throw new RumoVaultError(
      "invalid_input",
      `Invalid JSON pointer: ${pointer}`
    );
  }

  return pointer
    .slice(1)
    .split("/")
    .filter(Boolean)
    .reduce<unknown>((current, segment) => {
      const key = segment.replace(/~1/g, "/").replace(/~0/g, "~");

      if (Array.isArray(current)) {
        return current[Number(key)];
      }

      if (current && typeof current === "object") {
        return (current as Record<string, unknown>)[key];
      }

      return undefined;
    }, data);
}

function referencesOfType(
  references: ReferenceEntry[],
  type: ArtifactType,
  status: ArtifactStatus
): ReferenceEntry[] {
  return references
    .filter((reference) => reference.type === type && reference.status === status)
    .sort(compareLatestFirst);
}

function latestReference(
  references: ReferenceEntry[],
  type: ArtifactType,
  status: ArtifactStatus
): ReferenceEntry | undefined {
  return referencesOfType(references, type, status)[0];
}

function compareLatestFirst(left: ReferenceEntry, right: ReferenceEntry): number {
  const leftKey = left.updated_at ?? left.id;
  const rightKey = right.updated_at ?? right.id;
  return rightKey.localeCompare(leftKey);
}

function renderContextText(question: string, loop: string, references: ReferenceEntry[]): string {
  const lines = [
    `Question: ${question}`,
    `Loop: ${loop}`,
    "",
    "References:"
  ];

  if (references.length === 0) {
    lines.push("- None.");
  } else {
    lines.push(
      ...references.map((reference) => {
        return `- \`${reference.id}\` (${reference.type}, ${reference.status}): ${reference.title}`;
      })
    );
  }

  return lines.join("\n");
}
