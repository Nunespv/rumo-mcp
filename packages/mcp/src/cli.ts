#!/usr/bin/env node
import path from "node:path";
import { access } from "node:fs/promises";
import {
  getAgenda,
  getPerformance,
  getSnapshotDiff,
  getValuedBook,
  initVault,
  renderAgenda,
  renderPerformance,
  renderSnapshotDiff,
  renderValuedSnapshot
} from "@rumo/core";
import { startStdioServer } from "./server.js";

const argv = process.argv.slice(2);
const vaultPath = parseVaultPath(argv, process.env.RUMO_VAULT);

if (argv[0] === "show") {
  runShow(positionalArgs(argv.slice(1)), vaultPath).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
} else {
  if (!vaultPath) {
    console.error("Rumo MCP requires a vault path. Use --vault <path> or set RUMO_VAULT.");
    process.exit(1);
  }

  startServer(vaultPath).catch((error: unknown) => {
    console.error("Fatal error in Rumo MCP server:", error);
    process.exit(1);
  });
}

/**
 * Start the server, creating a fresh vault on first run. This is what makes a
 * packaged (one-click) install work for a non-technical user: they pick a
 * folder, and if it has no book yet we initialize it — no separate setup step.
 */
async function startServer(resolvedVaultPath: string): Promise<void> {
  await ensureVaultInitialized(resolvedVaultPath);
  await startStdioServer({ vaultPath: resolvedVaultPath });
  console.error(`Rumo MCP running on stdio with vault: ${resolvedVaultPath}`);
}

async function ensureVaultInitialized(resolvedVaultPath: string): Promise<void> {
  try {
    await access(path.join(resolvedVaultPath, "book", "current.json"));
  } catch {
    // No book yet → an empty/new folder. Create the vault so first-run "just works".
    await initVault(resolvedVaultPath, { createEmptyBook: true });
    console.error(`Initialized a new Rumo vault at: ${resolvedVaultPath}`);
  }
}

/**
 * `rumo show ...` — a thin wrapper that prints the shared core renderer.
 * The rendering is identical to what the `get_valued_book` / `diff_snapshots`
 * MCP tools return, so the visual is constant across surfaces.
 */
async function runShow(args: string[], resolvedVaultPath: string | undefined): Promise<void> {
  if (!resolvedVaultPath) {
    throw new Error("Rumo CLI requires a vault path. Use --vault <path> or set RUMO_VAULT.");
  }

  const [subcommand, ...rest] = args;

  if (subcommand === "book") {
    const valued = await getValuedBook(resolvedVaultPath, rest[0]);
    console.log(renderValuedSnapshot(valued));
    return;
  }

  if (subcommand === "diff") {
    const [fromRef, toRef] = rest;
    if (!fromRef || !toRef) {
      throw new Error("Usage: rumo show diff <from-snapshot-ref> <to-snapshot-ref>");
    }
    const diff = await getSnapshotDiff(resolvedVaultPath, fromRef, toRef);
    console.log(renderSnapshotDiff(diff));
    return;
  }

  if (subcommand === "performance") {
    const series = await getPerformance(resolvedVaultPath);
    console.log(renderPerformance(series));
    return;
  }

  if (subcommand === "agenda") {
    const agenda = await getAgenda(resolvedVaultPath);
    console.log(renderAgenda(agenda));
    return;
  }

  throw new Error(
    "Usage:\n" +
      "  rumo show book [snapshot-ref]              valued book (latest snapshot by default)\n" +
      "  rumo show diff <from-ref> <to-ref>         change between two snapshots\n" +
      "  rumo show performance                       value / return / composition across EoM reports\n" +
      "  rumo show agenda                            what's waiting / accepted / recently changed"
  );
}

/** Positional args, skipping `--vault <path>` / `--vault=<path>` and other flags. */
function positionalArgs(args: string[]): string[] {
  const positionals: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === "--vault") {
      index += 1;
      continue;
    }

    if (arg === undefined || arg.startsWith("--")) {
      continue;
    }

    positionals.push(arg);
  }

  return positionals;
}

function parseVaultPath(args: string[], envVaultPath: string | undefined): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === "--help" || arg === "-h") {
      console.error(
        "Usage:\n" +
          "  rumo-mcp --vault <path>                    run the MCP server\n" +
          "  rumo-mcp show book [snapshot-ref]          print the valued book\n" +
          "  rumo-mcp show diff <from-ref> <to-ref>     print a snapshot diff\n" +
          "  rumo-mcp show performance                  print the performance series (EoM reports)\n" +
          "  rumo-mcp show agenda                       print the vault agenda"
      );
      process.exit(0);
    }

    if (arg === "--vault") {
      const next = args[index + 1];
      return next ? path.resolve(next) : undefined;
    }

    if (arg?.startsWith("--vault=")) {
      return path.resolve(arg.slice("--vault=".length));
    }
  }

  return envVaultPath ? path.resolve(envVaultPath) : undefined;
}
