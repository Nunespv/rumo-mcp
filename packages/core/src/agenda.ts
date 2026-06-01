import type {
  AgendaSnapshotChange,
  GetAgendaOptions,
  ReferenceEntry,
  SnapshotDiff,
  VaultAgenda
} from "./types.js";

/**
 * Pure vault-agenda builder + renderer.
 *
 * The agenda answers "what should I look at right now?" by aggregating what
 * the vault already has — proposals waiting, accepted memory, recent runs,
 * the last NAV move. No parsing of artifact bodies in v1; everything comes
 * from reference metadata + an optional snapshot diff.
 */

const DEFAULT_RECENT_RUNS = 5;

function compareUpdatedAtDesc(left: ReferenceEntry, right: ReferenceEntry): number {
  const leftKey = left.updated_at ?? "";
  const rightKey = right.updated_at ?? "";
  if (leftKey === rightKey) {
    return right.id.localeCompare(left.id);
  }
  return rightKey.localeCompare(leftKey);
}

/** Build a VaultAgenda from a list of references and an optional latest diff. */
export function buildAgenda(
  references: ReferenceEntry[],
  latestDiff: SnapshotDiff | undefined,
  options: GetAgendaOptions = {}
): VaultAgenda {
  const now = options.now ?? new Date();
  const recentLimit = options.recent_runs_limit ?? DEFAULT_RECENT_RUNS;

  const openProposals = references
    .filter((reference) => reference.type === "proposal" && reference.status === "proposed")
    .sort(compareUpdatedAtDesc);

  const needsEditsProposals = references
    .filter((reference) => reference.type === "proposal" && reference.status === "needs_edits")
    .sort(compareUpdatedAtDesc);

  const acceptedDecisions = references
    .filter((reference) => reference.type === "decision" && reference.status === "accepted")
    .sort(compareUpdatedAtDesc);

  const acceptedTheses = references
    .filter((reference) => reference.type === "thesis" && reference.status === "accepted")
    .sort(compareUpdatedAtDesc);

  const allRuns = references
    .filter((reference) => reference.type === "run")
    .sort(compareUpdatedAtDesc);
  const recentRuns = allRuns.slice(0, recentLimit);

  const snapshots = references
    .filter((reference) => reference.type === "snapshot")
    .sort((left, right) => right.id.localeCompare(left.id));

  const workflows = references
    .filter((reference) => reference.type === "workflow" && reference.status !== "archived")
    .sort((left, right) => left.id.localeCompare(right.id));

  const agenda: VaultAgenda = {
    generated_at: now.toISOString(),
    open_proposals: openProposals,
    needs_edits_proposals: needsEditsProposals,
    accepted_decisions: acceptedDecisions,
    accepted_theses: acceptedTheses,
    recent_runs: recentRuns,
    run_count: allRuns.length,
    snapshot_count: snapshots.length,
    available_workflows: workflows
  };

  // Suggest a next workflow from the current state. Explainable, light rules;
  // matches known runbook ids and stays silent if they aren't present.
  const waiting = openProposals.length + needsEditsProposals.length;
  if (waiting > 0) {
    const pipeline = workflows.find((workflow) => workflow.id === "workflow:decision-pipeline");
    if (pipeline) {
      agenda.suggested_workflow_ref = pipeline.id;
      agenda.suggested_workflow_reason = `${waiting} proposal${waiting === 1 ? "" : "s"} awaiting review.`;
    }
  } else {
    const review = workflows.find((workflow) => workflow.id === "workflow:review");
    if (review) {
      agenda.suggested_workflow_ref = review.id;
      agenda.suggested_workflow_reason = "Nothing pending — run your periodic review.";
    }
  }

  const latestSnapshot = snapshots[0];
  if (latestSnapshot !== undefined) {
    agenda.latest_snapshot_ref = latestSnapshot.id;
  }

  if (latestDiff) {
    const change: AgendaSnapshotChange = {
      from_ref: latestDiff.from_ref,
      to_ref: latestDiff.to_ref,
      from_date: latestDiff.from_date,
      to_date: latestDiff.to_date,
      nav_abs_change: latestDiff.nav_abs_change
    };
    if (latestDiff.nav_pct_change !== undefined) {
      change.nav_pct_change = latestDiff.nav_pct_change;
    }
    // top mover: the largest absolute changed position
    const topMover = latestDiff.position_changes.find(
      (positionChange) =>
        positionChange.status === "changed" && positionChange.abs_change !== undefined
    );
    if (topMover) {
      change.top_mover_symbol = topMover.symbol;
      if (topMover.abs_change !== undefined) {
        change.top_mover_change = topMover.abs_change;
      }
      if (topMover.pct_change !== undefined) {
        change.top_mover_pct = topMover.pct_change;
      }
    }
    agenda.latest_change = change;
  }

  return agenda;
}

// --- Rendering -------------------------------------------------------------

function money(value: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function signedMoney(value: number): string {
  return `${value >= 0 ? "+" : "-"}${money(Math.abs(value))}`;
}

function signedPct(fraction: number): string {
  return `${fraction >= 0 ? "+" : "-"}${(Math.abs(fraction) * 100).toFixed(1)}%`;
}

function indentLines(lines: string[], prefix = "  "): string[] {
  return lines.map((line) => `${prefix}${line}`);
}

/** Render a VaultAgenda as a fixed-format text block. */
export function renderAgenda(agenda: VaultAgenda): string {
  const lines: string[] = [];
  lines.push(`Vault agenda — generated ${agenda.generated_at}`);
  lines.push("");

  // Waiting on you
  const waitingTotal = agenda.open_proposals.length + agenda.needs_edits_proposals.length;
  lines.push(
    `WAITING ON YOU — ${agenda.open_proposals.length} open, ${agenda.needs_edits_proposals.length} needs_edits`
  );
  if (waitingTotal === 0) {
    lines.push("  — nothing pending.");
  } else {
    for (const proposal of agenda.open_proposals) {
      lines.push(`  • ${proposal.id}`);
      lines.push(`    ${proposal.title}`);
    }
    for (const proposal of agenda.needs_edits_proposals) {
      lines.push(`  • ${proposal.id}  (needs_edits)`);
      lines.push(`    ${proposal.title}`);
    }
  }
  lines.push("");

  // Standing memory
  lines.push(
    `STANDING MEMORY — ${agenda.accepted_decisions.length} decision${agenda.accepted_decisions.length === 1 ? "" : "s"}, ${agenda.accepted_theses.length} thes${agenda.accepted_theses.length === 1 ? "is" : "es"}`
  );
  if (agenda.accepted_decisions.length === 0 && agenda.accepted_theses.length === 0) {
    lines.push("  — nothing canonized yet.");
  } else {
    for (const decision of agenda.accepted_decisions) {
      lines.push(`  • ${decision.id}`);
      lines.push(`    ${decision.title}`);
    }
    for (const thesis of agenda.accepted_theses) {
      lines.push(`  • ${thesis.id}`);
      lines.push(`    ${thesis.title}`);
    }
  }
  lines.push("");

  // Recent runs
  if (agenda.run_count > 0) {
    const cap = agenda.recent_runs.length;
    const total = agenda.run_count;
    lines.push(`RECENT RUNS — last ${cap} of ${total}`);
    for (const run of agenda.recent_runs) {
      lines.push(`  • ${run.id}`);
      lines.push(`    ${run.title}`);
    }
    lines.push("");
  }

  // Latest change
  if (agenda.latest_change) {
    const change = agenda.latest_change;
    const navPct =
      change.nav_pct_change === undefined ? "" : `, ${signedPct(change.nav_pct_change)}`;
    lines.push(
      `LATEST CHANGE — ${change.from_ref} (${change.from_date}) → ${change.to_ref} (${change.to_date})`
    );
    lines.push(`  NAV: ${signedMoney(change.nav_abs_change)}${navPct}`);
    if (
      change.top_mover_symbol !== undefined &&
      change.top_mover_change !== undefined
    ) {
      const moverPct =
        change.top_mover_pct === undefined ? "" : ` (${signedPct(change.top_mover_pct)})`;
      lines.push(
        `  Top mover: ${change.top_mover_symbol} ${signedMoney(change.top_mover_change)}${moverPct}`
      );
    }
  } else if (agenda.latest_snapshot_ref) {
    lines.push(`LATEST SNAPSHOT — ${agenda.latest_snapshot_ref} (no prior snapshot to compare)`);
  } else if (agenda.snapshot_count === 0) {
    lines.push("LATEST CHANGE — no snapshots yet.");
  }

  // Workflows
  if (agenda.available_workflows.length > 0) {
    lines.push("");
    lines.push(`WORKFLOWS — ${agenda.available_workflows.length} available`);
    for (const workflow of agenda.available_workflows) {
      lines.push(`  • ${workflow.id}`);
      lines.push(`    ${workflow.title}`);
    }
    if (agenda.suggested_workflow_ref) {
      lines.push("");
      lines.push(
        `SUGGESTED NEXT — ${agenda.suggested_workflow_ref}` +
          (agenda.suggested_workflow_reason ? `  (${agenda.suggested_workflow_reason})` : "")
      );
    }
  }

  // suppress unused import warning if linting is strict — indentLines is a helper kept for future sections
  void indentLines;

  return lines.join("\n").trimEnd();
}
