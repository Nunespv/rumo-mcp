import type {
  Cashflow,
  CashflowLedger,
  RecordCashflowInput
} from "./types.js";

/**
 * Pure cash-flow ledger helpers.
 *
 * The ledger captures external cash flows — deposits and withdrawals into or
 * out of the portfolio. Trades and dividends are out of scope (they don't
 * change NAV in the investment-performance sense).
 *
 * No filesystem access here; the vault layer owns getCashflows/recordCashflow.
 */

export const CASHFLOW_LEDGER_PATH = "cashflows/ledger.json";

/** A fresh, empty ledger. Used when the vault has no cashflows file yet. */
export function emptyLedger(baseCurrency = "USD", now = new Date()): CashflowLedger {
  const timestamp = now.toISOString();
  return {
    schema: "rumo.cashflows.v1",
    base_currency: baseCurrency,
    created_at: timestamp,
    updated_at: timestamp,
    entries: []
  };
}

/** Generate the next id for a given date, given the existing ledger. */
export function nextCashflowId(ledger: CashflowLedger, date: string): string {
  const prefix = `cf-${date}-`;
  const maxSeq = ledger.entries.reduce((max, entry) => {
    if (!entry.id.startsWith(prefix)) {
      return max;
    }
    const seq = Number.parseInt(entry.id.slice(prefix.length), 10);
    return Number.isFinite(seq) && seq > max ? seq : max;
  }, 0);
  return `${prefix}${String(maxSeq + 1).padStart(3, "0")}`;
}

/** Append a cash-flow entry, returning the updated ledger and the new entry. */
export function addCashflow(
  ledger: CashflowLedger,
  input: RecordCashflowInput
): { ledger: CashflowLedger; entry: Cashflow } {
  const now = input.now ?? new Date();
  const timestamp = now.toISOString();
  const currency = input.currency ?? ledger.base_currency;
  const id = input.id ?? nextCashflowId(ledger, input.date);

  const entry: Cashflow = {
    id,
    date: input.date,
    type: input.type,
    amount: input.amount,
    currency,
    created_at: timestamp
  };
  if (input.note !== undefined) {
    entry.note = input.note;
  }

  const entries = [...ledger.entries, entry].sort((left, right) => {
    if (left.date === right.date) {
      return left.id.localeCompare(right.id);
    }
    return left.date.localeCompare(right.date);
  });

  const updatedLedger: CashflowLedger = {
    ...ledger,
    updated_at: timestamp,
    entries
  };

  return { ledger: updatedLedger, entry };
}

/**
 * Sum of (deposits − withdrawals) within the period (fromDate, toDate], in the
 * ledger's base currency. Entries in other currencies are ignored — v1 only
 * supports base-currency cash flows for the return computation.
 */
export function netCashflowsBetween(
  ledger: CashflowLedger,
  fromDate: string,
  toDate: string
): number {
  return ledger.entries.reduce((sum, entry) => {
    if (entry.date <= fromDate || entry.date > toDate) {
      return sum;
    }
    if (entry.currency !== ledger.base_currency) {
      return sum;
    }
    const signed = entry.type === "deposit" ? entry.amount : -entry.amount;
    return sum + signed;
  }, 0);
}

/** True if any base-currency cash flow falls in the (fromDate, toDate] period. */
export function hasCashflowsBetween(
  ledger: CashflowLedger,
  fromDate: string,
  toDate: string
): boolean {
  return ledger.entries.some(
    (entry) =>
      entry.currency === ledger.base_currency &&
      entry.date > fromDate &&
      entry.date <= toDate
  );
}

/** Total net cashflows across the whole ledger (in base currency). */
export function totalNetCashflows(ledger: CashflowLedger): number {
  return ledger.entries.reduce((sum, entry) => {
    if (entry.currency !== ledger.base_currency) {
      return sum;
    }
    return sum + (entry.type === "deposit" ? entry.amount : -entry.amount);
  }, 0);
}

/** Does the ledger have any base-currency entries? */
export function hasAnyBaseCurrencyEntries(ledger: CashflowLedger): boolean {
  return ledger.entries.some((entry) => entry.currency === ledger.base_currency);
}
