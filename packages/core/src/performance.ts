import type {
  CashflowLedger,
  FactorWeight,
  PerformancePeriod,
  PerformancePoint,
  PerformanceSeries,
  Snapshot
} from "./types.js";
import {
  hasAnyBaseCurrencyEntries,
  hasCashflowsBetween,
  netCashflowsBetween,
  totalNetCashflows
} from "./cashflow.js";
import { valueSnapshot } from "./valuation.js";

/**
 * Performance series engine. Pure — operates on already-loaded reports (or any
 * snapshot-shaped points) and a cash-flow ledger. The vault layer owns the
 * orchestration (getPerformance reads the monthly reports/).
 *
 * Per-period return uses the original Rumo_app's formula, over TOTAL
 * portfolio value (priced positions + base-currency cash), not priced-NAV
 * alone — a deposit that lands in cash raises total value, so the cash-flow
 * adjustment only nets out cleanly when both sides use the same total:
 *   investment_return = end_value − start_value − net_cashflows
 *   return_pct        = investment_return / start_value
 *
 * If no base-currency cash flows fall in a period, `net_cashflows` is 0 and
 * the return is simply the raw value change — the renderer states this fallback
 * explicitly so it isn't mistaken for a true return.
 */

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Reduce a snapshot to its performance-point headline numbers. */
export function snapshotToPoint(snapshot: Snapshot): PerformancePoint {
  const valued = valueSnapshot(snapshot);
  return {
    snapshot_ref: valued.snapshot_ref,
    snapshot_date: valued.snapshot_date,
    base_currency: valued.base_currency,
    nav: valued.nav,
    cash_total: valued.cash_total,
    total: valued.total,
    factor_weights: valued.factor_weights,
    priced_count: valued.priced_count,
    unpriced_count: valued.unpriced_count
  };
}

/** Build the full performance series from sorted snapshots + a cash-flow ledger. */
export function buildPerformanceSeries(
  snapshots: Snapshot[],
  ledger: CashflowLedger
): PerformanceSeries {
  const sorted = [...snapshots].sort((left, right) =>
    left.snapshot_date.localeCompare(right.snapshot_date)
  );
  const points = sorted.map(snapshotToPoint);

  const periods: PerformancePeriod[] = [];
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1]!;
    const to = points[i]!;
    const netCf = round2(netCashflowsBetween(ledger, from.snapshot_date, to.snapshot_date));
    const cashflowsRecorded = hasCashflowsBetween(
      ledger,
      from.snapshot_date,
      to.snapshot_date
    );
    const investmentReturn = round2(to.total - from.total - netCf);

    const period: PerformancePeriod = {
      from_ref: from.snapshot_ref,
      to_ref: to.snapshot_ref,
      from_date: from.snapshot_date,
      to_date: to.snapshot_date,
      from_value: from.total,
      to_value: to.total,
      value_abs_change: round2(to.total - from.total),
      net_cashflows: netCf,
      investment_return: investmentReturn,
      cashflows_recorded: cashflowsRecorded
    };
    if (from.total !== 0) {
      period.return_pct = round4(investmentReturn / from.total);
    }
    periods.push(period);
  }

  const firstPoint = points[0];
  const lastPoint = points[points.length - 1];

  // In-window net cash flows: the relevant slice for series-return math.
  // Cash flows that pre-date the first snapshot are already reflected in
  // first_nav; subtracting them again would double-count.
  const inWindowNetCf =
    firstPoint && lastPoint
      ? round2(
          netCashflowsBetween(ledger, firstPoint.snapshot_date, lastPoint.snapshot_date)
        )
      : 0;

  const series: PerformanceSeries = {
    base_currency: ledger.base_currency,
    points,
    periods,
    total_return_abs:
      firstPoint && lastPoint ? round2(lastPoint.total - firstPoint.total - inWindowNetCf) : 0,
    total_net_cashflows: inWindowNetCf,
    any_cashflows_recorded: hasAnyBaseCurrencyEntries(ledger)
  };

  // Lifetime totals — informational; the full ledger, not just the window.
  const lifetimeEntries = ledger.entries.filter(
    (entry) => entry.currency === ledger.base_currency
  );
  if (lifetimeEntries.length > 0) {
    series.lifetime_net_cashflows = round2(totalNetCashflows(ledger));
    series.lifetime_entry_count = lifetimeEntries.length;
    const lifetimeFirst = lifetimeEntries[0]?.date;
    const lifetimeLast = lifetimeEntries[lifetimeEntries.length - 1]?.date;
    if (lifetimeFirst !== undefined) {
      series.lifetime_first_date = lifetimeFirst;
    }
    if (lifetimeLast !== undefined) {
      series.lifetime_last_date = lifetimeLast;
    }
  }

  if (firstPoint && lastPoint) {
    series.series_start_date = firstPoint.snapshot_date;
    series.series_end_date = lastPoint.snapshot_date;
    if (firstPoint.total !== 0) {
      series.total_return_pct = round4(series.total_return_abs / firstPoint.total);
    }
  }

  return series;
}

// --- Rendering -------------------------------------------------------------

function money(value: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function pct(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

function signedMoney(value: number): string {
  return `${value >= 0 ? "+" : "-"}${money(Math.abs(value))}`;
}

function signedPct(fraction: number): string {
  return `${fraction >= 0 ? "+" : "-"}${(Math.abs(fraction) * 100).toFixed(1)}%`;
}

type Align = "l" | "r";

function table(headers: string[], rows: string[][], aligns: Align[]): string {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => row[index]?.length ?? 0))
  );
  const renderRow = (cells: string[]): string =>
    cells
      .map((cell, index) => {
        const width = widths[index] ?? 0;
        const padding = " ".repeat(Math.max(0, width - cell.length));
        return aligns[index] === "r" ? padding + cell : cell + padding;
      })
      .join("  ")
      .trimEnd();
  const separator = widths.map((width) => "-".repeat(width)).join("  ");
  return [renderRow(headers), separator, ...rows.map(renderRow)].join("\n");
}

/** Render a PerformanceSeries as a fixed-format text block. */
export function renderPerformance(series: PerformanceSeries): string {
  const pointCount = series.points.length;
  if (pointCount === 0) {
    return "Performance — no reports yet.";
  }

  const lines: string[] = [];
  const range =
    series.series_start_date && series.series_end_date
      ? ` (${series.series_start_date} → ${series.series_end_date})`
      : "";
  lines.push(
    `Performance — ${pointCount} report${pointCount === 1 ? "" : "s"}${range} · ${series.base_currency}`
  );
  lines.push("");

  // Total portfolio value trend (priced positions + cash)
  lines.push("Value trend:");
  const valueRows = series.points.map((point) => [
    point.snapshot_date,
    money(point.total),
    point.unpriced_count === 0
      ? `${point.priced_count} priced`
      : `${point.priced_count} priced, ${point.unpriced_count} unpriced`
  ]);
  lines.push(table(["DATE", "VALUE", "COVERAGE"], valueRows, ["l", "r", "l"]));
  lines.push("");

  // Period returns
  if (series.periods.length > 0) {
    lines.push("Period returns:");
    const periodRows = series.periods.map((period) => [
      `${period.from_date} → ${period.to_date}`,
      signedMoney(period.value_abs_change),
      signedMoney(period.net_cashflows),
      signedMoney(period.investment_return),
      period.return_pct === undefined ? "—" : signedPct(period.return_pct)
    ]);
    lines.push(
      table(["PERIOD", "Δ VALUE", "CASHFLOWS", "RETURN", "%"], periodRows, [
        "l",
        "r",
        "r",
        "r",
        "r"
      ])
    );
    lines.push("");
  }

  if (!series.any_cashflows_recorded) {
    lines.push(
      "Note: no base-currency cash flows recorded; period return falls back to raw value change."
    );
    lines.push("");
  }

  // Composition history — factor × date matrix
  const factorSet = new Set<string>();
  for (const point of series.points) {
    for (const factorWeight of point.factor_weights) {
      factorSet.add(factorWeight.factor);
    }
  }
  if (factorSet.size > 0) {
    const factors = [...factorSet].sort();
    const dates = series.points.map((point) => point.snapshot_date);
    const compRows = factors.map((factor) => [
      factor,
      ...series.points.map((point) => {
        const match = point.factor_weights.find(
          (factorWeight: FactorWeight) => factorWeight.factor === factor
        );
        return match ? pct(match.weight) : "—";
      })
    ]);
    lines.push("Composition history:");
    lines.push(
      table(["FACTOR", ...dates], compRows, ["l", ...dates.map((): Align => "r")])
    );
    lines.push("");
  }

  // Total
  const totalReturnText =
    series.total_return_pct !== undefined
      ? `${signedMoney(series.total_return_abs)} (${signedPct(series.total_return_pct)})`
      : signedMoney(series.total_return_abs);
  const cashflowText =
    series.total_net_cashflows !== 0
      ? `; ${signedMoney(series.total_net_cashflows)} net cash flows in window`
      : "";
  lines.push(`Total return: ${totalReturnText}${cashflowText}`);

  if (
    series.lifetime_net_cashflows !== undefined &&
    series.lifetime_entry_count !== undefined &&
    series.lifetime_entry_count > 0
  ) {
    const range =
      series.lifetime_first_date && series.lifetime_last_date
        ? ` (${series.lifetime_first_date} → ${series.lifetime_last_date})`
        : "";
    lines.push(
      `Capital invested to date: ${signedMoney(series.lifetime_net_cashflows)} across ${series.lifetime_entry_count} entries${range}`
    );
  }

  return lines.join("\n").trimEnd();
}
