import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createSnapshot,
  deriveLiquidity,
  diffSnapshots,
  getValuedBook,
  initVault,
  renderSnapshotDiff,
  renderValuedSnapshot,
  updateBook,
  valueSnapshot,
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

test("valueSnapshot converts multi-currency cash via FX rates", () => {
  const snap: Snapshot = {
    schema: "rumo.snapshot.v1",
    id: "snapshot:2026-05-23",
    snapshot_date: "2026-05-23",
    book_ref: "book:current",
    base_currency: "USD",
    fx_rates: { NOK: 0.1082, EUR: 1.1605 },
    positions: [
      { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_price: 50000, market_value: 50000 }
    ],
    cash: [
      { currency: "USD", amount: 1000 },
      { currency: "NOK", amount: 831000 },
      { currency: "GBP", amount: 500 } // no rate -> uncounted
    ]
  };

  const valued = valueSnapshot(snap);
  assert.equal(valued.nav, 50000);
  // 1000 USD + 831000*0.1082 NOK + 0 (GBP uncounted) = 90914.20
  assert.equal(valued.cash_total, 90914.2);
  assert.equal(valued.total, 140914.2);
  const gbp = valued.cash_breakdown?.find((c) => c.currency === "GBP");
  assert.equal(gbp?.uncounted, true);
  assert.equal(gbp?.base_value, 0);
  assert.equal(valued.cash_breakdown?.find((c) => c.currency === "NOK")?.base_value, 89914.2);
});

test("valueSnapshot computes NAV, weights, and factor weights", () => {
  const snap = snapshot("snapshot:2026-05-18", "2026-05-18", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_price: 60000, market_value: 60000 },
    { id: "position:eth", symbol: "ETH", currency: "USD", quantity: 10, factor: "crypto-beta", market_price: 3000, market_value: 30000 },
    { id: "position:googl", symbol: "GOOGL", currency: "USD", quantity: 1, factor: "quality-growth", market_price: 10000, market_value: 10000 },
    { id: "position:jup", symbol: "JUP", currency: "USD", quantity: 100, factor: "crypto-beta" }
  ]);

  const valued = valueSnapshot(snap);
  assert.equal(valued.nav, 100000);
  assert.equal(valued.priced_count, 3);
  assert.equal(valued.unpriced_count, 1);
  // priced positions sorted by value descending
  assert.equal(valued.priced_positions[0]?.symbol, "BTC");
  assert.equal(valued.priced_positions[0]?.weight, 0.6);

  const crypto = valued.factor_weights.find((factor) => factor.factor === "crypto-beta");
  assert.equal(crypto?.market_value, 90000);
  assert.equal(crypto?.weight, 0.9);
  // JUP is crypto-beta but unpriced — excluded from the factor count
  assert.equal(crypto?.position_count, 2);

  assert.equal(valued.unpriced_positions[0]?.symbol, "JUP");
});

test("valueSnapshot excludes unpriced positions from NAV", () => {
  const snap = snapshot("snapshot:x", "2026-05-18", [
    { id: "position:a", symbol: "A", currency: "USD", quantity: 1, market_price: 100, market_value: 100 },
    { id: "position:b", symbol: "B", currency: "USD", quantity: 1 }
  ]);
  const valued = valueSnapshot(snap);
  assert.equal(valued.nav, 100);
  assert.equal(valued.unpriced_count, 1);
  assert.equal(valued.priced_positions[0]?.weight, 1);
});

test("deriveLiquidity defaults from asset_class", () => {
  assert.equal(deriveLiquidity("NFT"), "illiquid");
  assert.equal(deriveLiquidity("Real Estate"), "illiquid");
  assert.equal(deriveLiquidity("PFP Collection"), "illiquid");
  assert.equal(deriveLiquidity("Pre-IPO"), "illiquid");
  assert.equal(deriveLiquidity("Equity"), "liquid");
  assert.equal(deriveLiquidity("Crypto"), "liquid");
  assert.equal(deriveLiquidity(undefined), "liquid");
});

test("valueSnapshot splits liquid vs illiquid and factors only the liquid book", () => {
  const snap = snapshot("snapshot:2026-05-25", "2026-05-25", [
    { id: "position:sol", symbol: "SOL", currency: "USD", quantity: 1, factor: "crypto-beta", asset_class: "Crypto", market_value: 70000 },
    { id: "position:googl", symbol: "GOOGL", currency: "USD", quantity: 1, factor: "quality-growth", asset_class: "Equity", market_value: 30000 },
    // illiquid via explicit flag (factor still crypto-beta, but must NOT count)
    { id: "position:xcopy", symbol: "XCOPY", currency: "USD", quantity: 2, factor: "crypto-beta", liquidity: "illiquid", market_value: 13000 },
    // illiquid via asset_class default
    { id: "position:madlads", symbol: "MAD_LADS", currency: "USD", quantity: 2, factor: "crypto-beta", asset_class: "NFT", market_value: 1000 }
  ]);

  const valued = valueSnapshot(snap);

  // investable = liquid only (SOL + GOOGL); illiquid = XCOPY + MAD_LADS; nav = all priced
  assert.equal(valued.investable_nav, 100000);
  assert.equal(valued.illiquid_value, 14000);
  assert.equal(valued.illiquid_count, 2);
  assert.equal(valued.nav, 114000);

  // factor weights computed over investable_nav (100k), illiquid crypto-beta excluded
  const crypto = valued.factor_weights.find((f) => f.factor === "crypto-beta");
  assert.equal(crypto?.market_value, 70000); // only SOL, NOT the NFTs
  assert.equal(crypto?.weight, 0.7); // 70k / 100k investable, not / 114k
  assert.equal(crypto?.position_count, 1);
  const quality = valued.factor_weights.find((f) => f.factor === "quality-growth");
  assert.equal(quality?.weight, 0.3);

  // liquid position weight = / investable_nav; illiquid weight = / total
  const sol = valued.priced_positions.find((p) => p.symbol === "SOL");
  assert.equal(sol?.liquidity, "liquid");
  assert.equal(sol?.weight, 0.7);
  const madlads = valued.priced_positions.find((p) => p.symbol === "MAD_LADS");
  assert.equal(madlads?.liquidity, "illiquid");
  // 1000 / total (114000 + 0 cash) ≈ 0.0088
  assert.equal(madlads?.weight, 0.0088);
});

test("diffSnapshots computes NAV change and per-position change", () => {
  const from = snapshot("snapshot:2026-05-16", "2026-05-16", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 50000 },
    { id: "position:eth", symbol: "ETH", currency: "USD", quantity: 10, factor: "crypto-beta", market_value: 30000 }
  ]);
  const to = snapshot("snapshot:2026-05-18", "2026-05-18", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 60000 },
    { id: "position:eth", symbol: "ETH", currency: "USD", quantity: 10, factor: "crypto-beta", market_value: 24000 }
  ]);

  const diff = diffSnapshots(from, to);
  assert.equal(diff.from_nav, 80000);
  assert.equal(diff.to_nav, 84000);
  assert.equal(diff.nav_abs_change, 4000);
  assert.equal(diff.nav_pct_change, 0.05);

  // largest absolute mover first
  assert.equal(diff.position_changes[0]?.symbol, "BTC");
  assert.equal(diff.position_changes[0]?.abs_change, 10000);
  assert.equal(diff.position_changes[0]?.pct_change, 0.2);

  const eth = diff.position_changes.find((change) => change.symbol === "ETH");
  assert.equal(eth?.abs_change, -6000);
});

test("renderValuedSnapshot produces a deterministic text block", () => {
  const snap = snapshot("snapshot:2026-05-18", "2026-05-18", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 60000 },
    { id: "position:jup", symbol: "JUP", currency: "USD", quantity: 1, factor: "crypto-beta" }
  ]);
  const text = renderValuedSnapshot(valueSnapshot(snap));
  assert.match(text, /Valued book — snapshot:2026-05-18/);
  assert.match(text, /Investable NAV: 60,000\.00 USD/);
  assert.match(text, /Unpriced \(excluded from NAV\): JUP/);
  // same input, byte-identical output
  assert.equal(renderValuedSnapshot(valueSnapshot(snap)), text);
});

test("renderSnapshotDiff produces a deterministic text block", () => {
  const from = snapshot("snapshot:2026-05-16", "2026-05-16", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 50000 }
  ]);
  const to = snapshot("snapshot:2026-05-18", "2026-05-18", [
    { id: "position:btc", symbol: "BTC", currency: "USD", quantity: 1, factor: "crypto-beta", market_value: 60000 }
  ]);
  const text = renderSnapshotDiff(diffSnapshots(from, to));
  assert.match(text, /snapshot:2026-05-16.+snapshot:2026-05-18/);
  assert.match(text, /\+10,000\.00/);
  assert.equal(renderSnapshotDiff(diffSnapshots(from, to)), text);
});

test("getValuedBook reads and values the latest snapshot", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rumo-valuation-"));
  await initVault(root, { now: new Date("2026-05-16T10:00:00Z") });
  await updateBook(root, {
    positions: [
      { symbol: "BTC", quantity: 1, factor: "crypto-beta" },
      { symbol: "GOOGL", quantity: 2, factor: "quality-growth" }
    ],
    now: new Date("2026-05-16T11:00:00Z")
  });
  await createSnapshot(root, {
    snapshotDate: "2026-05-18",
    marketValues: [
      { position_ref: "position:btc", market_price: 60000, market_value: 60000 },
      { position_ref: "position:googl", market_price: 100, market_value: 200 }
    ],
    now: new Date("2026-05-18T10:00:00Z")
  });

  const valued = await getValuedBook(root);
  assert.equal(valued.snapshot_ref, "snapshot:2026-05-18");
  assert.equal(valued.nav, 60200);
  assert.equal(valued.priced_count, 2);
});
