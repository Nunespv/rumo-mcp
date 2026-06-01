import type {
  FactorChange,
  FactorWeight,
  Liquidity,
  PositionChange,
  Snapshot,
  SnapshotDiff,
  ValuedPosition,
  ValuedSnapshot
} from "./types.js";

/**
 * Pure valuation, diff, and rendering over snapshots.
 *
 * No filesystem access — these operate on already-loaded `Snapshot` objects so
 * they stay trivially testable. The vault layer loads snapshots and calls in.
 *
 * Positions with no `market_value` are treated as unpriced and excluded from
 * NAV — surfaced explicitly, never silently dropped. This is how the accepted
 * price-unreliable decision is honored: the snapshot omits unreliable prices,
 * and valuation reflects that omission rather than guessing.
 */

const UNCLASSIFIED = "(unclassified)";

/**
 * Asset classes treated as illiquid by default — no continuous market, valued by
 * floor/appraisal/last-mark, not reallocatable. Matched case-insensitively as a
 * substring so "Real Estate", "real_estate", "NFT", "PFP Collection" all hit.
 */
const ILLIQUID_ASSET_CLASSES = [
  "nft",
  "real estate",
  "real_estate",
  "realestate",
  "collectible",
  "collection",
  "private",
  "pre-ipo",
  "preipo",
  "pre ipo",
  "art"
];

/**
 * Default liquidity for a position from its asset_class, used when the position
 * has no explicit `liquidity`. Unknown/absent asset classes default to liquid —
 * the conservative choice (a real holding stays in the factored book unless we
 * positively know it's illiquid).
 */
export function deriveLiquidity(assetClass?: string): Liquidity {
  if (typeof assetClass !== "string") {
    return "liquid";
  }
  const normalized = assetClass.toLowerCase();
  return ILLIQUID_ASSET_CLASSES.some((token) => normalized.includes(token)) ? "illiquid" : "liquid";
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Value a snapshot: priced positions, NAV, per-factor weights, unpriced list. */
export function valueSnapshot(snapshot: Snapshot): ValuedSnapshot {
  const priced: ValuedPosition[] = [];
  const unpriced: ValuedPosition[] = [];

  for (const position of snapshot.positions) {
    const isPriced = typeof position.market_value === "number";
    const valued: ValuedPosition = {
      id: position.id,
      symbol: position.symbol,
      quantity: position.quantity,
      priced: isPriced
    };
    if (position.name !== undefined) {
      valued.name = position.name;
    }
    if (position.factor !== undefined) {
      valued.factor = position.factor;
    }
    valued.liquidity = position.liquidity ?? deriveLiquidity(position.asset_class);
    if (position.market_price !== undefined) {
      valued.market_price = position.market_price;
    }
    if (position.market_value !== undefined) {
      valued.market_value = position.market_value;
    }
    (isPriced ? priced : unpriced).push(valued);
  }

  // Split priced positions by liquidity. The LIQUID sleeve is the reallocatable,
  // factored book; ILLIQUID assets (NFTs, real estate, …) count toward net worth
  // but are excluded from factor weights — you can't rebalance them like a token.
  const liquidPriced = priced.filter((position) => position.liquidity !== "illiquid");
  const illiquidPriced = priced.filter((position) => position.liquidity === "illiquid");

  let investableNav = round2(liquidPriced.reduce((sum, position) => sum + (position.market_value ?? 0), 0));
  let illiquidValue = round2(illiquidPriced.reduce((sum, position) => sum + (position.market_value ?? 0), 0));
  let nav = round2(investableNav + illiquidValue);

  // Aggregate reports (e.g. imported history) carry no per-position breakdown —
  // fall back to the recorded total, treated as fully liquid (per-position
  // illiquid tracking post-dates that history).
  if (priced.length === 0 && typeof snapshot.total_market_value === "number") {
    nav = round2(snapshot.total_market_value);
    investableNav = nav;
    illiquidValue = 0;
  }

  // Convert every cash holding into the base currency using the snapshot's FX
  // rates (base currency is implicitly 1). Non-base currencies without a rate
  // are surfaced as uncounted rather than silently dropped.
  const fxRates = snapshot.fx_rates ?? {};
  const cashBreakdown = snapshot.cash.map((cash) => {
    const isBase = cash.currency === snapshot.base_currency;
    const rate = isBase ? 1 : fxRates[cash.currency];
    const entry: { currency: string; amount: number; base_value: number; uncounted?: boolean } = {
      currency: cash.currency,
      amount: cash.amount,
      base_value: round2(cash.amount * (rate ?? 0))
    };
    if (!isBase && rate === undefined) {
      entry.uncounted = true;
    }
    return entry;
  });
  const cashTotal = round2(cashBreakdown.reduce((sum, entry) => sum + entry.base_value, 0));
  const total = round2(nav + cashTotal);

  // Per-position weight uses different denominators by design: liquid positions
  // are weighed against the investable (reallocatable) book; illiquid against
  // total net worth. They render in separate sections, so the denominators
  // don't get mixed.
  for (const position of liquidPriced) {
    position.weight = investableNav > 0 ? round4((position.market_value ?? 0) / investableNav) : 0;
  }
  for (const position of illiquidPriced) {
    position.weight = total > 0 ? round4((position.market_value ?? 0) / total) : 0;
  }

  // Factor weights are computed over the LIQUID book only — the whole point of
  // the split: illiquid assets never dilute the factor mix that drives Jawz.
  const byFactor = new Map<string, { value: number; count: number }>();
  for (const position of liquidPriced) {
    const factor = position.factor ?? UNCLASSIFIED;
    const entry = byFactor.get(factor) ?? { value: 0, count: 0 };
    entry.value += position.market_value ?? 0;
    entry.count += 1;
    byFactor.set(factor, entry);
  }

  const factorWeights: FactorWeight[] = [...byFactor.entries()]
    .map(([factor, entry]) => ({
      factor,
      market_value: round2(entry.value),
      weight: investableNav > 0 ? round4(entry.value / investableNav) : 0,
      position_count: entry.count
    }))
    .sort((left, right) => right.market_value - left.market_value);

  priced.sort((left, right) => (right.market_value ?? 0) - (left.market_value ?? 0));
  unpriced.sort((left, right) => left.symbol.localeCompare(right.symbol));

  return {
    snapshot_ref: snapshot.id,
    snapshot_date: snapshot.snapshot_date,
    base_currency: snapshot.base_currency,
    nav,
    investable_nav: investableNav,
    illiquid_value: illiquidValue,
    illiquid_count: illiquidPriced.length,
    cash_total: cashTotal,
    cash_breakdown: cashBreakdown,
    total,
    priced_positions: priced,
    unpriced_positions: unpriced,
    factor_weights: factorWeights,
    priced_count: priced.length,
    unpriced_count: unpriced.length
  };
}

/** Diff two snapshots: per-position change, per-factor change, NAV change. */
export function diffSnapshots(from: Snapshot, to: Snapshot): SnapshotDiff {
  const fromValued = valueSnapshot(from);
  const toValued = valueSnapshot(to);

  const fromById = new Map(from.positions.map((position) => [position.id, position]));
  const toById = new Map(to.positions.map((position) => [position.id, position]));
  const allIds = new Set([...fromById.keys(), ...toById.keys()]);

  const positionChanges: PositionChange[] = [];
  for (const id of allIds) {
    const fromPosition = fromById.get(id);
    const toPosition = toById.get(id);
    const reference = toPosition ?? fromPosition;
    if (!reference) {
      continue;
    }

    const fromValue = fromPosition?.market_value;
    const toValue = toPosition?.market_value;

    let status: PositionChange["status"];
    if (!fromPosition) {
      status = "new";
    } else if (!toPosition) {
      status = "removed";
    } else if (typeof fromValue !== "number" || typeof toValue !== "number") {
      status = "unpriced";
    } else {
      status = "changed";
    }

    const change: PositionChange = {
      id,
      symbol: reference.symbol,
      status
    };
    if (reference.factor !== undefined) {
      change.factor = reference.factor;
    }
    if (fromValue !== undefined) {
      change.from_value = fromValue;
    }
    if (toValue !== undefined) {
      change.to_value = toValue;
    }

    if (status === "changed" && typeof fromValue === "number" && typeof toValue === "number") {
      change.abs_change = round2(toValue - fromValue);
      if (fromValue !== 0) {
        change.pct_change = round4((toValue - fromValue) / fromValue);
      }
    }

    positionChanges.push(change);
  }

  positionChanges.sort(
    (left, right) => Math.abs(right.abs_change ?? 0) - Math.abs(left.abs_change ?? 0)
  );

  const fromFactors = new Map(fromValued.factor_weights.map((factor) => [factor.factor, factor]));
  const toFactors = new Map(toValued.factor_weights.map((factor) => [factor.factor, factor]));
  const allFactors = new Set([...fromFactors.keys(), ...toFactors.keys()]);

  const factorChanges: FactorChange[] = [...allFactors]
    .map((factor) => {
      const fromFactor = fromFactors.get(factor);
      const toFactor = toFactors.get(factor);
      return {
        factor,
        from_value: fromFactor?.market_value ?? 0,
        to_value: toFactor?.market_value ?? 0,
        abs_change: round2((toFactor?.market_value ?? 0) - (fromFactor?.market_value ?? 0)),
        from_weight: fromFactor?.weight ?? 0,
        to_weight: toFactor?.weight ?? 0
      };
    })
    .sort((left, right) => right.to_value - left.to_value);

  const diff: SnapshotDiff = {
    from_ref: from.id,
    to_ref: to.id,
    from_date: from.snapshot_date,
    to_date: to.snapshot_date,
    from_nav: fromValued.nav,
    to_nav: toValued.nav,
    nav_abs_change: round2(toValued.nav - fromValued.nav),
    position_changes: positionChanges,
    factor_changes: factorChanges
  };

  if (fromValued.nav !== 0) {
    diff.nav_pct_change = round4((toValued.nav - fromValued.nav) / fromValued.nav);
  }

  return diff;
}

// --- Rendering -------------------------------------------------------------
// One renderer, reused by the MCP tool response and the CLI, so the visual is
// constant across calls and surfaces.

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

/** Render a valued snapshot as a fixed-format text block. */
export function renderValuedSnapshot(valued: ValuedSnapshot): string {
  const lines: string[] = [];
  lines.push(`Valued book — ${valued.snapshot_ref} (${valued.snapshot_date})`);
  lines.push("");

  const positionRow = (position: ValuedPosition): string[] => [
    position.symbol,
    position.factor ?? UNCLASSIFIED,
    money(position.market_value ?? 0),
    pct(position.weight ?? 0)
  ];
  const liquid = valued.priced_positions.filter((position) => position.liquidity !== "illiquid");
  const illiquid = valued.priced_positions.filter((position) => position.liquidity === "illiquid");

  lines.push("Investable book (liquid):");
  lines.push(table(["SYMBOL", "FACTOR", "VALUE", "WEIGHT"], liquid.map(positionRow), ["l", "l", "r", "r"]));
  lines.push("");

  if (illiquid.length > 0) {
    lines.push("Illiquid (excluded from factor weights · weight = % of total):");
    lines.push(table(["SYMBOL", "FACTOR", "VALUE", "WEIGHT"], illiquid.map(positionRow), ["l", "l", "r", "r"]));
    lines.push("");
  }

  lines.push(
    `Investable NAV: ${money(valued.investable_nav)} ${valued.base_currency}` +
      `  ·  ${valued.priced_count - valued.illiquid_count} liquid, ${valued.illiquid_count} illiquid, ${valued.unpriced_count} unpriced`
  );
  if (valued.illiquid_value > 0) {
    lines.push(`Illiquid: ${money(valued.illiquid_value)} ${valued.base_currency}`);
  }
  if (valued.cash_total > 0) {
    lines.push(`Cash: ${money(valued.cash_total)} ${valued.base_currency}`);
  }
  lines.push(`Total net worth: ${money(valued.total)} ${valued.base_currency}`);
  lines.push("");

  const factorRows = valued.factor_weights.map((factor) => [
    factor.factor,
    money(factor.market_value),
    pct(factor.weight),
    `(${factor.position_count})`
  ]);
  lines.push("Factor weights (% of investable book):");
  lines.push(table(["FACTOR", "VALUE", "WEIGHT", "N"], factorRows, ["l", "r", "r", "r"]));

  if (valued.unpriced_positions.length > 0) {
    lines.push("");
    lines.push(
      `Unpriced (excluded from NAV): ${valued.unpriced_positions
        .map((position) => position.symbol)
        .join(", ")}`
    );
  }

  return lines.join("\n");
}

/** Render a snapshot diff as a fixed-format text block. */
export function renderSnapshotDiff(diff: SnapshotDiff): string {
  const lines: string[] = [];
  lines.push(`Snapshot diff — ${diff.from_ref} (${diff.from_date}) → ${diff.to_ref} (${diff.to_date})`);
  lines.push("");

  const navChange =
    `NAV: ${money(diff.from_nav)} → ${money(diff.to_nav)}` +
    `  (${signedMoney(diff.nav_abs_change)}` +
    (diff.nav_pct_change === undefined ? "" : `, ${signedPct(diff.nav_pct_change)}`) +
    ")";
  lines.push(navChange);
  lines.push("");

  const factorRows = diff.factor_changes.map((factor) => [
    factor.factor,
    money(factor.from_value),
    money(factor.to_value),
    signedMoney(factor.abs_change),
    `${pct(factor.from_weight)} → ${pct(factor.to_weight)}`
  ]);
  lines.push("Factor changes:");
  lines.push(
    table(["FACTOR", "FROM", "TO", "CHANGE", "WEIGHT"], factorRows, ["l", "r", "r", "r", "l"])
  );
  lines.push("");

  const movers = diff.position_changes
    .filter((change) => change.status === "changed" && change.abs_change !== undefined)
    .slice(0, 10)
    .map((change) => [
      change.symbol,
      signedMoney(change.abs_change ?? 0),
      change.pct_change === undefined ? "—" : signedPct(change.pct_change)
    ]);
  if (movers.length > 0) {
    lines.push("Top movers:");
    lines.push(table(["SYMBOL", "CHANGE", "%"], movers, ["l", "r", "r"]));
  }

  const notable = diff.position_changes.filter(
    (change) => change.status === "new" || change.status === "removed"
  );
  if (notable.length > 0) {
    lines.push("");
    lines.push(
      `Positions added/removed: ${notable
        .map((change) => `${change.symbol} (${change.status})`)
        .join(", ")}`
    );
  }

  return lines.join("\n");
}
