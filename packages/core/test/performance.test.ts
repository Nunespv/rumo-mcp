import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  addCashflow,
  buildPerformanceSeries,
  emptyLedger,
  generateEomReport,
  getCashflows,
  getPerformance,
  getReports,
  hasCashflowsBetween,
  initVault,
  netCashflowsBetween,
  nextCashflowId,
  recordCashflow,
  renderPerformance,
  totalNetCashflows,
  updateBook,
  type Snapshot
} from "../src/index.js";

function snapshot(id: string, date: string, positions: Snapshot["positions"]): Snapshot {
  return {
    schema: "rumo.snapshot.v1",
    id,
    snapshot_date: date,
    book_ref: "book:current",
    base_currency: "USD",
    positions,
    cash: []
  };
}

// --- Cash-flow ledger ------------------------------------------------------

test("emptyLedger and nextCashflowId generate stable ids", () => {
  const ledger = emptyLedger("USD", new Date("2026-05-20T10:00:00Z"));
  assert.equal(ledger.entries.length, 0);
  assert.equal(ledger.base_currency, "USD");
  assert.equal(nextCashflowId(ledger, "2026-05-20"), "cf-2026-05-20-001");
});

test("addCashflow appends and increments id per date", () => {
  let ledger = emptyLedger("USD");
  ({ ledger } = addCashflow(ledger, {
    date: "2026-05-20",
    type: "deposit",
    amount: 1000,
    now: new Date("2026-05-20T10:00:00Z")
  }));
  ({ ledger } = addCashflow(ledger, {
    date: "2026-05-20",
    type: "withdrawal",
    amount: 200,
    note: "fees",
    now: new Date("2026-05-20T11:00:00Z")
  }));
  ({ ledger } = addCashflow(ledger, {
    date: "2026-05-21",
    type: "deposit",
    amount: 500,
    now: new Date("2026-05-21T10:00:00Z")
  }));

  assert.equal(ledger.entries.length, 3);
  assert.equal(ledger.entries[0]?.id, "cf-2026-05-20-001");
  assert.equal(ledger.entries[1]?.id, "cf-2026-05-20-002");
  assert.equal(ledger.entries[1]?.note, "fees");
  assert.equal(ledger.entries[2]?.id, "cf-2026-05-21-001");
});

test("netCashflowsBetween respects window and base currency", () => {
  let ledger = emptyLedger("USD");
  ({ ledger } = addCashflow(ledger, { date: "2026-05-16", type: "deposit", amount: 1000 }));
  ({ ledger } = addCashflow(ledger, { date: "2026-05-17", type: "withdrawal", amount: 200 }));
  ({ ledger } = addCashflow(ledger, { date: "2026-05-18", type: "deposit", amount: 500, currency: "EUR" }));
  ({ ledger } = addCashflow(ledger, { date: "2026-05-19", type: "deposit", amount: 300 }));

  // (2026-05-16, 2026-05-19] — exclude opener, include 17/18/19; EUR (18) ignored
  assert.equal(netCashflowsBetween(ledger, "2026-05-16", "2026-05-19"), -200 + 300);
  assert.equal(hasCashflowsBetween(ledger, "2026-05-16", "2026-05-19"), true);
  // Period with no base-currency entries
  assert.equal(hasCashflowsBetween(ledger, "2026-05-17", "2026-05-18"), false);
  // Total
  assert.equal(totalNetCashflows(ledger), 1000 - 200 + 300);
});

// --- Performance engine ----------------------------------------------------

test("buildPerformanceSeries falls back to raw NAV change with no cash flows", () => {
  const ledger = emptyLedger("USD");
  const from = snapshot("snapshot:2026-05-16", "2026-05-16", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 50000 }
  ]);
  const to = snapshot("snapshot:2026-05-19", "2026-05-19", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 55000 }
  ]);

  const series = buildPerformanceSeries([from, to], ledger);
  assert.equal(series.points.length, 2);
  assert.equal(series.periods.length, 1);

  const period = series.periods[0]!;
  assert.equal(period.from_value, 50000);
  assert.equal(period.to_value, 55000);
  assert.equal(period.net_cashflows, 0);
  assert.equal(period.investment_return, 5000);
  assert.equal(period.return_pct, 0.1);
  assert.equal(period.cashflows_recorded, false);
  assert.equal(series.any_cashflows_recorded, false);
});

test("buildPerformanceSeries produces true return when cash flows recorded", () => {
  let ledger = emptyLedger("USD");
  // Deposit $10K mid-period — without adjustment a +$5K real gain would look like a $15K gain
  ({ ledger } = addCashflow(ledger, {
    date: "2026-05-17",
    type: "deposit",
    amount: 10000
  }));

  const from = snapshot("snapshot:2026-05-16", "2026-05-16", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 50000 }
  ]);
  const to = snapshot("snapshot:2026-05-19", "2026-05-19", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 65000 }
  ]);

  const series = buildPerformanceSeries([from, to], ledger);
  const period = series.periods[0]!;
  assert.equal(period.value_abs_change, 15000); // raw
  assert.equal(period.net_cashflows, 10000);
  assert.equal(period.investment_return, 5000); // true return
  assert.equal(period.return_pct, 0.1);
  assert.equal(period.cashflows_recorded, true);
  assert.equal(series.any_cashflows_recorded, true);
});

test("buildPerformanceSeries excludes out-of-window cash flows from series return", () => {
  let ledger = emptyLedger("USD");
  // Pre-window deposit — already part of first_nav, must not be subtracted again.
  ({ ledger } = addCashflow(ledger, { date: "2020-08-11", type: "deposit", amount: 100000 }));
  // In-window deposit — this one DOES adjust the return.
  ({ ledger } = addCashflow(ledger, { date: "2026-05-17", type: "deposit", amount: 10000 }));

  const from = snapshot("snapshot:2026-05-16", "2026-05-16", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 50000 }
  ]);
  const to = snapshot("snapshot:2026-05-19", "2026-05-19", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 65000 }
  ]);

  const series = buildPerformanceSeries([from, to], ledger);
  // Series return nets only the in-window flow: 65k - 50k - 10k = 5k true return
  assert.equal(series.total_return_abs, 5000);
  assert.equal(series.total_net_cashflows, 10000);
  // Lifetime totals reflect the full ledger, both pre- and in-window.
  assert.equal(series.lifetime_entry_count, 2);
  assert.equal(series.lifetime_net_cashflows, 110000);
  assert.equal(series.lifetime_first_date, "2020-08-11");
  assert.equal(series.lifetime_last_date, "2026-05-17");
});

test("renderPerformance is deterministic", () => {
  const ledger = emptyLedger("USD");
  const a = snapshot("snapshot:2026-05-16", "2026-05-16", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 50000 }
  ]);
  const b = snapshot("snapshot:2026-05-19", "2026-05-19", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 55000 }
  ]);
  const series = buildPerformanceSeries([a, b], ledger);
  const text = renderPerformance(series);
  assert.match(text, /Performance — 2 reports/);
  assert.match(text, /Value trend:/);
  assert.match(text, /Period returns:/);
  assert.match(text, /no base-currency cash flows recorded/);
  assert.match(text, /Composition history:/);
  // byte-identical second time
  assert.equal(renderPerformance(buildPerformanceSeries([a, b], ledger)), text);
});

// --- End-to-end via vault helpers ------------------------------------------

test("getCashflows returns empty ledger when no file exists", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rumo-cf-empty-"));
  await initVault(root, { now: new Date("2026-05-20T10:00:00Z") });
  const ledger = await getCashflows(root);
  assert.equal(ledger.entries.length, 0);
  assert.equal(ledger.base_currency, "USD");
});

test("generateEomReport + getPerformance combines monthly reports + ledger", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rumo-perf-e2e-"));
  await initVault(root, { now: new Date("2026-04-30T09:00:00Z") });

  await updateBook(root, {
    positions: [{ symbol: "BTC", quantity: 1, factor: "crypto-beta" }],
    now: new Date("2026-04-30T10:00:00Z")
  });

  const april = await generateEomReport(root, {
    period: "2026-04",
    marketValues: [{ position_ref: "position:btc", market_price: 50000, market_value: 50000 }],
    now: new Date("2026-04-30T11:00:00Z")
  });
  assert.equal(april.report_ref, "report:2026-04");
  assert.equal(april.path, "reports/2026-04.json");
  assert.equal(april.total_market_value, 50000);

  await recordCashflow(root, {
    date: "2026-05-17",
    type: "deposit",
    amount: 10000,
    note: "mid-period deposit",
    now: new Date("2026-05-17T12:00:00Z")
  });

  await generateEomReport(root, {
    period: "2026-05",
    marketValues: [{ position_ref: "position:btc", market_price: 65000, market_value: 65000 }],
    now: new Date("2026-05-31T11:00:00Z")
  });

  const reports = await getReports(root);
  assert.equal(reports.length, 2);
  assert.equal(reports[0]?.snapshot_date, "2026-04-30"); // month-end, not run date
  assert.equal(reports[1]?.snapshot_date, "2026-05-31");

  const series = await getPerformance(root);
  assert.equal(series.points.length, 2);
  const period = series.periods[0]!;
  assert.equal(period.from_value, 50000);
  assert.equal(period.to_value, 65000);
  assert.equal(period.net_cashflows, 10000);
  assert.equal(period.investment_return, 5000); // 65k - 50k - 10k deposit
  assert.equal(period.return_pct, 0.1);
  assert.equal(period.cashflows_recorded, true);
  assert.equal(series.any_cashflows_recorded, true);
});

test("generateEomReport values real estate from manual_value, includes cash in total", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rumo-perf-manual-"));
  await initVault(root, { now: new Date("2026-05-31T09:00:00Z") });

  await updateBook(root, {
    positions: [
      { symbol: "BTC", quantity: 1, factor: "crypto-beta", asset_class: "crypto" },
      {
        symbol: "HOME",
        quantity: 1,
        factor: "real-estate",
        asset_class: "real-estate",
        manual_value: 400000
      }
    ],
    cash: [{ currency: "USD", amount: 25000 }],
    now: new Date("2026-05-31T10:00:00Z")
  });

  const result = await generateEomReport(root, {
    period: "2026-05",
    marketValues: [{ position_ref: "position:btc", market_price: 60000, market_value: 60000 }],
    now: new Date("2026-05-31T11:00:00Z")
  });

  // 60k BTC + 400k real estate (manual) + 25k cash
  assert.equal(result.total_market_value, 485000);

  const reports = await getReports(root);
  const report = reports[0]!;
  const home = report.positions.find((position) => position.symbol === "HOME");
  assert.equal(home?.market_value, 400000); // manual_value carried through

  const series = await getPerformance(root);
  // Trend value is total portfolio value (priced positions + cash)
  assert.equal(series.points[0]?.total, 485000);
});

test("getPerformance reads aggregate (positions-less) reports via total fallback", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rumo-perf-agg-"));
  await initVault(root, { now: new Date("2026-05-31T09:00:00Z") });

  // Simulate imported history: aggregate-only reports, no per-position breakdown.
  await fs.mkdir(path.join(root, "reports"), { recursive: true });
  const aggregate = (period: string, date: string, total: number): string =>
    JSON.stringify({
      schema: "rumo.eom-report.v1",
      id: `report:${period}`,
      status: "accepted",
      period,
      snapshot_date: date,
      book_ref: "book:current",
      base_currency: "USD",
      source: "moonshot-app-history",
      positions: [],
      cash: [],
      total_market_value: total
    });
  await fs.writeFile(path.join(root, "reports", "2021-08.json"), aggregate("2021-08", "2021-08-31", 100000));
  await fs.writeFile(path.join(root, "reports", "2021-09.json"), aggregate("2021-09", "2021-09-30", 120000));

  const series = await getPerformance(root);
  assert.equal(series.points.length, 2);
  assert.equal(series.points[0]?.total, 100000);
  assert.equal(series.points[1]?.total, 120000);
  // No cash flows in window → raw value change is the return.
  assert.equal(series.periods[0]?.investment_return, 20000);
});
