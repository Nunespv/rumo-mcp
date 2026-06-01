import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildReferenceIndex,
  buildContextPack,
  createProposal,
  createRun,
  createSnapshot,
  getBook,
  initVault,
  listReferences,
  rebuildReferenceIndex,
  reviewProposal,
  resolveReference,
  updateBook,
  validateVault
} from "../src/index.js";

const fixtureVaultPath = path.resolve(process.cwd(), "../../examples/rumo-vault");

test("validates the example vault", async () => {
  const result = await validateVault(fixtureVaultPath);

  assert.equal(result.valid, true);
  assert.equal(result.missing_required_folders.length, 0);
  assert.equal(result.invalid_files.length, 0);
  assert.ok(result.references.some((reference) => reference.id === "book:current"));
  assert.ok(result.references.some((reference) => reference.id === "proposal:2026-05-15-risk-balance"));
});

test("builds a reference index from canonical files", async () => {
  const index = await buildReferenceIndex(fixtureVaultPath, new Date("2026-05-15T00:00:00Z"));
  const ids = index.references.map((reference) => reference.id);

  assert.equal(index.schema, "rumo.reference_index.v1");
  assert.equal(index.generated_at, "2026-05-15T00:00:00.000Z");
  assert.deepEqual(ids, [...ids].sort((left, right) => left.localeCompare(right)));
  assert.ok(ids.includes("position:btc"));
  assert.ok(ids.includes("thesis:btc"));
});

test("reads the current book", async () => {
  const book = await getBook(fixtureVaultPath);

  assert.equal(book.id, "book:current");
  assert.equal(book.base_currency, "USD");
  assert.equal(book.positions.length, 2);
  assert.equal(book.positions[0]?.id, "position:aapl");
});

test("lists filtered references", async () => {
  const references = await listReferences(fixtureVaultPath, {
    types: ["thesis", "position"],
    statuses: ["accepted"],
    query: "btc"
  });

  assert.deepEqual(
    references.map((reference) => reference.id),
    ["position:btc", "thesis:btc"]
  );
});

test("resolves markdown and nested JSON references", async () => {
  const thesis = await resolveReference(fixtureVaultPath, "thesis:btc", {
    includeContent: true,
    contentMode: "summary"
  });

  assert.equal(thesis.reference.type, "thesis");
  assert.match(thesis.content ?? "", /Bitcoin is held as a scarce/);

  const position = await resolveReference(fixtureVaultPath, "position:btc", {
    includeContent: true,
    contentMode: "full"
  });

  assert.equal(position.reference.type, "position");
  assert.deepEqual((position.data as { id: string }).id, "position:btc");
});

test("initializes and indexes an empty vault", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rumo-vault-"));
  const now = new Date("2026-05-16T10:00:00Z");

  await initVault(tempRoot, {
    baseCurrency: "USD",
    createEmptyBook: true,
    now
  });

  const validation = await validateVault(tempRoot);
  assert.equal(validation.valid, true);

  const book = await getBook(tempRoot);
  assert.equal(book.as_of, "2026-05-16");
  assert.equal(book.positions.length, 0);

  const rebuilt = await rebuildReferenceIndex(tempRoot, now);
  assert.equal(rebuilt.reference_count, 1);
  assert.equal(rebuilt.index.references[0]?.id, "book:current");
});

test("creates a snapshot from the current book", async () => {
  const vaultPath = await copyFixtureVault();
  const result = await createSnapshot(vaultPath, {
    snapshotDate: "2026-05-16",
    marketValues: [
      {
        position_ref: "position:aapl",
        market_price: 200,
        market_value: 2400
      },
      {
        position_ref: "position:btc",
        market_price: 100000,
        market_value: 35000
      }
    ],
    notes: "Test snapshot.",
    now: new Date("2026-05-16T12:00:00Z")
  });

  assert.equal(result.snapshot_ref, "snapshot:2026-05-16");

  const references = await listReferences(vaultPath, {
    types: ["snapshot"],
    query: "2026-05-16"
  });

  assert.deepEqual(
    references.map((reference) => reference.id),
    ["snapshot:2026-05-16"]
  );

  const snapshot = await resolveReference(vaultPath, "snapshot:2026-05-16", {
    includeContent: true,
    contentMode: "full"
  });

  assert.match(snapshot.content ?? "", /"total_market_value": 42400/);
});

test("creates a run artifact and proposal artifact", async () => {
  const vaultPath = await copyFixtureVault();
  const now = new Date("2026-05-16T12:00:00Z");

  const run = await createRun(vaultPath, {
    loop: "understand-book",
    loopVersion: "0.1.0",
    title: "Jawz Understand Book Run",
    prompt: "Review the current book.",
    contextRefs: ["book:current", "thesis:btc"],
    output: "BTC remains the dominant source of volatility.",
    outputRefs: [],
    tags: ["jawz-loop"],
    now
  });

  assert.equal(run.run_ref, "run:2026-05-16-understand-book");

  const proposal = await createProposal(vaultPath, {
    proposalType: "review_item",
    title: "Review BTC Volatility",
    targetRefs: ["position:btc", "thesis:btc"],
    createdByRun: run.run_ref,
    proposal: "Review BTC volatility before adding exposure.",
    evidence: "The run identified BTC as the dominant source of volatility.",
    suggestedAction: "Define a maximum allocation range.",
    references: ["book:current"],
    tags: ["risk"],
    now
  });

  assert.equal(proposal.proposal_ref, "proposal:2026-05-16-review-btc-volatility");
  assert.equal(proposal.status, "proposed");

  const resolvedRun = await resolveReference(vaultPath, run.run_ref, {
    includeContent: true,
    contentMode: "summary"
  });
  assert.match(resolvedRun.content ?? "", /BTC remains the dominant source of volatility/);

  const resolvedProposal = await resolveReference(vaultPath, proposal.proposal_ref, {
    includeContent: true,
    contentMode: "summary"
  });
  assert.match(resolvedProposal.content ?? "", /Review BTC volatility before adding exposure/);

  const proposals = await listReferences(vaultPath, {
    types: ["proposal"],
    statuses: ["proposed"],
    query: "volatility"
  });
  assert.deepEqual(
    proposals.map((reference) => reference.id),
    ["proposal:2026-05-16-review-btc-volatility"]
  );
});

test("builds a context pack from accepted references", async () => {
  const result = await buildContextPack(fixtureVaultPath, {
    question: "What changed in the book?",
    loop: "understand-book",
    include: {
      book: true,
      latestSnapshot: true,
      acceptedTheses: true,
      acceptedDecisions: true,
      recentReviews: 1,
      priorRuns: 1,
      sources: ["source:fed-may-2026"]
    },
    focusRefs: ["position:btc"],
    now: new Date("2026-05-16T12:00:00Z")
  });

  assert.equal(result.context_pack.book_ref, "book:current");
  assert.equal(result.context_pack.snapshot_ref, "snapshot:2026-05-15");
  assert.ok(result.context_pack.thesis_refs.includes("thesis:btc"));
  assert.ok(result.context_pack.decision_refs.includes("decision:2026-05-15-hold-btc"));
  assert.deepEqual(result.context_pack.source_refs, ["source:fed-may-2026"]);
  assert.match(result.context_text, /`position:btc`/);
});

test("reviews a proposal in place", async () => {
  const vaultPath = await copyFixtureVault();
  const result = await reviewProposal(vaultPath, {
    proposalRef: "proposal:2026-05-15-risk-balance",
    decision: "accepted",
    reviewedBy: "human",
    reviewNotes: "Accepted as a risk review item.",
    now: new Date("2026-05-16T12:00:00Z")
  });

  assert.equal(result.proposal_status, "accepted");

  const reviewed = await resolveReference(vaultPath, "proposal:2026-05-15-risk-balance", {
    includeContent: true,
    contentMode: "full"
  });

  assert.equal(reviewed.reference.status, "accepted");
  assert.match(reviewed.content ?? "", /Accepted as a risk review item/);
});

test("promotes an accepted proposal into a decision artifact", async () => {
  const vaultPath = await copyFixtureVault();
  const result = await reviewProposal(vaultPath, {
    proposalRef: "proposal:2026-05-15-risk-balance",
    decision: "accepted",
    reviewedBy: "human",
    reviewNotes: "Accepted and promoted into a decision.",
    promoteTo: {
      artifactType: "decision",
      title: "Define BTC Risk Limit",
      body: "## Decision\n\nDefine a maximum BTC allocation before adding exposure.",
      decisionType: "risk_limit",
      references: ["position:btc", "thesis:btc"],
      tags: ["risk", "btc"]
    },
    now: new Date("2026-05-16T12:00:00Z")
  });

  assert.deepEqual(result.created_refs, ["decision:2026-05-16-define-btc-risk-limit"]);

  const decision = await resolveReference(vaultPath, "decision:2026-05-16-define-btc-risk-limit", {
    includeContent: true,
    contentMode: "summary"
  });

  assert.equal(decision.reference.status, "accepted");
  assert.match(decision.content ?? "", /Define a maximum BTC allocation/);

  const context = await buildContextPack(vaultPath, {
    question: "What decisions should ground the next run?",
    loop: "understand-book",
    include: {
      acceptedDecisions: true
    }
  });

  assert.ok(context.context_pack.decision_refs.includes("decision:2026-05-16-define-btc-risk-limit"));

  const proposal = await resolveReference(vaultPath, "proposal:2026-05-15-risk-balance", {
    includeContent: true,
    contentMode: "full"
  });

  assert.match(proposal.content ?? "", /promoted_refs/);
});

test("updates the book by upserting positions and cash", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rumo-vault-book-"));
  await initVault(tempRoot, { now: new Date("2026-05-16T10:00:00Z") });

  const first = await updateBook(tempRoot, {
    positions: [
      { symbol: "btc", name: "Bitcoin", asset_class: "crypto", quantity: 0.5, cost_basis: 30000 }
    ],
    cash: [{ currency: "USD", amount: 10000 }],
    asOf: "2026-05-16",
    source: "manual",
    now: new Date("2026-05-16T11:00:00Z")
  });

  assert.equal(first.book_ref, "book:current");
  assert.equal(first.position_count, 1);
  assert.deepEqual(first.cash_currencies, ["USD"]);

  const second = await updateBook(tempRoot, {
    positions: [
      { symbol: "BTC", quantity: 0.75 },
      { symbol: "AAPL", name: "Apple", quantity: 12, cost_basis: 180 }
    ],
    now: new Date("2026-05-16T12:00:00Z")
  });

  assert.equal(second.position_count, 2);

  const book = await getBook(tempRoot);
  const btc = book.positions.find((position) => position.id === "position:btc");
  assert.equal(btc?.quantity, 0.75);
  assert.equal(btc?.name, "Bitcoin");
  assert.equal(btc?.cost_basis, 30000);
  assert.equal(book.positions.find((position) => position.id === "position:aapl")?.quantity, 12);
  assert.equal(book.cash[0]?.amount, 10000);
});

test("records and preserves v0.2 position fields (factor, account, tax_wrapper)", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rumo-vault-v02-"));
  await initVault(tempRoot, { now: new Date("2026-05-16T10:00:00Z") });

  await updateBook(tempRoot, {
    positions: [
      {
        symbol: "VVSM.DE",
        name: "VanEck Semiconductor",
        asset_class: "ETF",
        quantity: 800,
        currency: "EUR",
        factor: "long-duration-growth",
        account: "Aposentadoria",
        tax_wrapper: "pension",
        acquired_at: "2025-01-15"
      }
    ],
    now: new Date("2026-05-16T11:00:00Z")
  });

  // A later upsert that only changes quantity must preserve the v0.2 fields.
  await updateBook(tempRoot, {
    positions: [{ symbol: "VVSM.DE", quantity: 850 }],
    now: new Date("2026-05-16T12:00:00Z")
  });

  const book = await getBook(tempRoot);
  const pos = book.positions.find((position) => position.id === "position:vvsm-de");
  assert.equal(pos?.quantity, 850);
  assert.equal(pos?.factor, "long-duration-growth");
  assert.equal(pos?.account, "Aposentadoria");
  assert.equal(pos?.tax_wrapper, "pension");
  assert.equal(pos?.acquired_at, "2025-01-15");
});

test("creates a run without doubling a date-prefixed slug", async () => {
  const vaultPath = await copyFixtureVault();
  const run = await createRun(vaultPath, {
    loop: "understand-book",
    loopVersion: "0.1.0",
    title: "Dated Slug Run",
    prompt: "Check slug handling.",
    contextRefs: ["book:current"],
    output: "Slug should not be double-dated.",
    slug: "2026-05-16-understand-book",
    now: new Date("2026-05-16T12:00:00Z")
  });

  assert.equal(run.run_ref, "run:2026-05-16-understand-book");
  assert.equal(run.path, "runs/2026-05-16-understand-book.md");
});

async function copyFixtureVault(): Promise<string> {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rumo-vault-copy-"));
  await fs.cp(fixtureVaultPath, tempRoot, { recursive: true });
  return tempRoot;
}
