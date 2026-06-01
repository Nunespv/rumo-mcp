import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildAgenda,
  createProposal,
  createRun,
  createSnapshot,
  getAgenda,
  initVault,
  renderAgenda,
  reviewProposal,
  updateBook,
  type ReferenceEntry,
  type SnapshotDiff
} from "../src/index.js";

function ref(
  type: ReferenceEntry["type"],
  id: string,
  title: string,
  status: ReferenceEntry["status"],
  updatedAt: string
): ReferenceEntry {
  return { id, type, title, status, path: `${type}s/${id.split(":")[1]}`, updated_at: updatedAt };
}

test("buildAgenda groups references by intent and applies the recent-runs limit", () => {
  const refs: ReferenceEntry[] = [
    ref("proposal", "proposal:p1", "Open one", "proposed", "2026-05-19T10:00:00Z"),
    ref("proposal", "proposal:p2", "Needs edits one", "needs_edits", "2026-05-19T11:00:00Z"),
    ref("proposal", "proposal:p3", "Accepted (excluded)", "accepted", "2026-05-19T09:00:00Z"),
    ref("decision", "decision:d1", "An accepted decision", "accepted", "2026-05-18T10:00:00Z"),
    ref("thesis", "thesis:t1", "An accepted thesis", "accepted", "2026-05-17T10:00:00Z"),
    ref("run", "run:r1", "Run 1", "recorded", "2026-05-17T10:00:00Z"),
    ref("run", "run:r2", "Run 2", "recorded", "2026-05-18T10:00:00Z"),
    ref("run", "run:r3", "Run 3", "recorded", "2026-05-19T10:00:00Z"),
    ref("snapshot", "snapshot:2026-05-18", "Snap 18", "accepted", "2026-05-18T11:00:00Z"),
    ref("snapshot", "snapshot:2026-05-19", "Snap 19", "accepted", "2026-05-19T11:00:00Z")
  ];

  const agenda = buildAgenda(refs, undefined, {
    recent_runs_limit: 2,
    now: new Date("2026-05-19T22:00:00Z")
  });

  assert.equal(agenda.open_proposals.length, 1);
  assert.equal(agenda.open_proposals[0]?.id, "proposal:p1");
  assert.equal(agenda.needs_edits_proposals.length, 1);
  assert.equal(agenda.accepted_decisions.length, 1);
  assert.equal(agenda.accepted_theses.length, 1);
  assert.equal(agenda.recent_runs.length, 2);
  assert.equal(agenda.recent_runs[0]?.id, "run:r3"); // most recent first
  assert.equal(agenda.run_count, 3);
  assert.equal(agenda.snapshot_count, 2);
  assert.equal(agenda.latest_snapshot_ref, "snapshot:2026-05-19");
});

test("buildAgenda surfaces latest-change headline when a diff is provided", () => {
  const refs: ReferenceEntry[] = [
    ref("snapshot", "snapshot:2026-05-18", "Snap 18", "accepted", "2026-05-18T11:00:00Z"),
    ref("snapshot", "snapshot:2026-05-19", "Snap 19", "accepted", "2026-05-19T11:00:00Z")
  ];

  const diff: SnapshotDiff = {
    from_ref: "snapshot:2026-05-18",
    to_ref: "snapshot:2026-05-19",
    from_date: "2026-05-18",
    to_date: "2026-05-19",
    from_nav: 100000,
    to_nav: 102000,
    nav_abs_change: 2000,
    nav_pct_change: 0.02,
    position_changes: [
      {
        id: "position:btc",
        symbol: "BTC",
        status: "changed",
        from_value: 50000,
        to_value: 51500,
        abs_change: 1500,
        pct_change: 0.03
      }
    ],
    factor_changes: []
  };

  const agenda = buildAgenda(refs, diff);
  assert.ok(agenda.latest_change);
  assert.equal(agenda.latest_change?.from_ref, "snapshot:2026-05-18");
  assert.equal(agenda.latest_change?.nav_abs_change, 2000);
  assert.equal(agenda.latest_change?.top_mover_symbol, "BTC");
  assert.equal(agenda.latest_change?.top_mover_change, 1500);
});

test("buildAgenda lists workflows and suggests one based on state", () => {
  const workflows: ReferenceEntry[] = [
    ref("workflow", "workflow:review", "Periodic Review", "accepted", "2026-05-21T10:00:00Z"),
    ref("workflow", "workflow:decision-pipeline", "Decision Pipeline", "accepted", "2026-05-21T10:00:00Z")
  ];

  // Nothing pending -> suggest review
  const idle = buildAgenda(workflows, undefined, { now: new Date("2026-05-21T12:00:00Z") });
  assert.equal(idle.available_workflows.length, 2);
  assert.equal(idle.suggested_workflow_ref, "workflow:review");

  // An open proposal -> suggest the decision pipeline
  const withProposal = buildAgenda(
    [...workflows, ref("proposal", "proposal:p1", "Open one", "proposed", "2026-05-21T11:00:00Z")],
    undefined,
    { now: new Date("2026-05-21T12:00:00Z") }
  );
  assert.equal(withProposal.suggested_workflow_ref, "workflow:decision-pipeline");
  assert.match(withProposal.suggested_workflow_reason ?? "", /1 proposal awaiting review/);
});

test("renderAgenda is deterministic and reports the empty state cleanly", () => {
  const refs: ReferenceEntry[] = [];
  const agenda = buildAgenda(refs, undefined, { now: new Date("2026-05-19T22:00:00Z") });
  const text = renderAgenda(agenda);
  assert.match(text, /WAITING ON YOU — 0 open, 0 needs_edits/);
  assert.match(text, /— nothing pending\./);
  assert.match(text, /STANDING MEMORY — 0 decisions, 0 theses/);
  assert.match(text, /— nothing canonized yet\./);
  assert.match(text, /LATEST CHANGE — no snapshots yet\./);
  // byte-identical second time
  assert.equal(renderAgenda(buildAgenda(refs, undefined, { now: new Date("2026-05-19T22:00:00Z") })), text);
});

test("getAgenda end-to-end: real vault with proposal, decision, run, two snapshots", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rumo-agenda-e2e-"));
  await initVault(root, { now: new Date("2026-05-16T09:00:00Z") });

  await updateBook(root, {
    positions: [{ symbol: "BTC", quantity: 1, factor: "crypto-beta" }],
    now: new Date("2026-05-16T10:00:00Z")
  });

  await createSnapshot(root, {
    snapshotDate: "2026-05-16",
    marketValues: [{ position_ref: "position:btc", market_price: 50000, market_value: 50000 }],
    now: new Date("2026-05-16T11:00:00Z")
  });

  await createSnapshot(root, {
    snapshotDate: "2026-05-19",
    marketValues: [{ position_ref: "position:btc", market_price: 55000, market_value: 55000 }],
    now: new Date("2026-05-19T11:00:00Z")
  });

  await createRun(root, {
    loop: "jawz",
    loopVersion: "0.1.0",
    title: "Price check",
    prompt: "test",
    contextRefs: ["book:current"],
    output: "BTC up 10%.",
    now: new Date("2026-05-19T12:00:00Z")
  });

  const proposal = await createProposal(root, {
    proposalType: "decision",
    title: "Trim BTC into the rally",
    targetRefs: ["position:btc"],
    proposal: "Trim 20%.",
    now: new Date("2026-05-19T13:00:00Z")
  });
  void proposal;

  // Accept a second proposal so we have a standing decision too.
  const reviewed = await createProposal(root, {
    proposalType: "decision",
    title: "Test cadence",
    targetRefs: ["book:current"],
    proposal: "Anchor reviews to FOMC.",
    now: new Date("2026-05-19T13:30:00Z")
  });
  await reviewProposal(root, {
    proposalRef: reviewed.proposal_ref,
    decision: "accepted",
    reviewedBy: "test",
    promoteTo: {
      artifactType: "decision",
      title: "Test cadence",
      body: "## Decision\n\nAnchor reviews to FOMC."
    },
    now: new Date("2026-05-19T14:00:00Z")
  });

  const agenda = await getAgenda(root);
  assert.equal(agenda.open_proposals.length, 1);
  assert.equal(agenda.open_proposals[0]?.title, "Trim BTC into the rally");
  assert.equal(agenda.accepted_decisions.length, 1);
  assert.equal(agenda.recent_runs.length, 1);
  assert.equal(agenda.snapshot_count, 2);
  assert.ok(agenda.latest_change, "expected latest_change for 2-snapshot vault");
  assert.equal(agenda.latest_change?.from_date, "2026-05-16");
  assert.equal(agenda.latest_change?.to_date, "2026-05-19");
  assert.equal(agenda.latest_change?.nav_abs_change, 5000);
});
