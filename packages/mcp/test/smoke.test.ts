import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const fixtureVaultPath = path.resolve(process.cwd(), "../../examples/rumo-vault");

test("serves Rumo tools over stdio", async () => {
  const transport = new StdioClientTransport({
    command: "node",
    args: ["dist/src/cli.js", "--vault", "../../examples/rumo-vault"]
  });
  const client = new Client({
    name: "rumo-smoke-test",
    version: "0.1.0"
  });

  try {
    await client.connect(transport);
    const tools = await client.listTools();
    const toolNames = tools.tools.map((tool) => tool.name);

    assert.ok(toolNames.includes("get_book"));
    assert.ok(toolNames.includes("update_book"));
    assert.ok(toolNames.includes("build_context_pack"));
    assert.ok(toolNames.includes("create_proposal"));
    assert.ok(toolNames.includes("review_proposal"));

    const result = await client.callTool({
      name: "get_book",
      arguments: {}
    });
    const content = result.content as Array<{ type: string; text?: string }>;

    assert.equal(content[0]?.type, "text");
    assert.match(content[0]?.text ?? "", /book:current/);
  } finally {
    await client.close();
  }
});

test("promotes an accepted proposal through stdio", async () => {
  const vaultPath = await copyFixtureVault();
  const transport = new StdioClientTransport({
    command: "node",
    args: ["dist/src/cli.js", "--vault", vaultPath]
  });
  const client = new Client({
    name: "rumo-promotion-test",
    version: "0.1.0"
  });

  try {
    await client.connect(transport);

    const review = await client.callTool({
      name: "review_proposal",
      arguments: {
        proposal_ref: "proposal:2026-05-15-risk-balance",
        decision: "accepted",
        reviewed_by: "human",
        review_notes: "Accepted and promoted through MCP.",
        promote_to: {
          artifact_type: "decision",
          title: "Define BTC Risk Limit",
          body: "## Decision\n\nDefine a maximum BTC allocation before adding exposure.",
          decision_type: "risk_limit",
          references: ["position:btc", "thesis:btc"]
        }
      }
    });
    const reviewContent = review.content as Array<{ type: string; text?: string }>;

    assert.match(reviewContent[0]?.text ?? "", /decision:/);

    const references = await client.callTool({
      name: "list_references",
      arguments: {
        types: ["decision"],
        query: "risk limit"
      }
    });
    const referencesContent = references.content as Array<{ type: string; text?: string }>;

    assert.match(referencesContent[0]?.text ?? "", /decision:/);
    assert.match(referencesContent[0]?.text ?? "", /Define BTC Risk Limit/);
  } finally {
    await client.close();
  }
});

test("records book positions through stdio", async () => {
  const vaultPath = await copyFixtureVault();
  const transport = new StdioClientTransport({
    command: "node",
    args: ["dist/src/cli.js", "--vault", vaultPath]
  });
  const client = new Client({
    name: "rumo-update-book-test",
    version: "0.1.0"
  });

  try {
    await client.connect(transport);

    const update = await client.callTool({
      name: "update_book",
      arguments: {
        positions: [{ symbol: "NVDA", name: "NVIDIA", quantity: 5, cost_basis: 450 }],
        cash: [{ currency: "USD", amount: 2500 }],
        as_of: "2026-05-16"
      }
    });
    const updateContent = update.content as Array<{ type: string; text?: string }>;

    assert.match(updateContent[0]?.text ?? "", /"position_count": 3/);

    const book = await client.callTool({ name: "get_book", arguments: {} });
    const bookContent = book.content as Array<{ type: string; text?: string }>;

    assert.match(bookContent[0]?.text ?? "", /position:nvda/);
    assert.match(bookContent[0]?.text ?? "", /NVIDIA/);
  } finally {
    await client.close();
  }
});

test("values the book and diffs snapshots through stdio", async () => {
  const vaultPath = await copyFixtureVault();
  const transport = new StdioClientTransport({
    command: "node",
    args: ["dist/src/cli.js", "--vault", vaultPath]
  });
  const client = new Client({
    name: "rumo-valuation-test",
    version: "0.1.0"
  });

  try {
    await client.connect(transport);

    await client.callTool({
      name: "update_book",
      arguments: {
        replace_positions: true,
        positions: [
          { symbol: "BTC", quantity: 1, factor: "crypto-beta" },
          { symbol: "GOOGL", quantity: 2, factor: "quality-growth" }
        ]
      }
    });

    for (const [date, btcValue] of [
      ["2099-01-01", 50000],
      ["2099-01-02", 60000]
    ] as const) {
      await client.callTool({
        name: "create_snapshot",
        arguments: {
          snapshot_date: date,
          market_values: [
            { position_ref: "position:btc", market_price: btcValue, market_value: btcValue },
            { position_ref: "position:googl", market_price: 100, market_value: 200 }
          ]
        }
      });
    }

    const valued = await client.callTool({ name: "get_valued_book", arguments: {} });
    const valuedContent = valued.content as Array<{ type: string; text?: string }>;
    assert.match(valuedContent[0]?.text ?? "", /"nav": 60200/);
    assert.match(valuedContent[0]?.text ?? "", /Valued book/);

    const diff = await client.callTool({
      name: "diff_snapshots",
      arguments: { from_ref: "snapshot:2099-01-01", to_ref: "snapshot:2099-01-02" }
    });
    const diffContent = diff.content as Array<{ type: string; text?: string }>;
    assert.match(diffContent[0]?.text ?? "", /"nav_abs_change": 10000/);
    assert.match(diffContent[0]?.text ?? "", /Snapshot diff/);
  } finally {
    await client.close();
  }
});

async function copyFixtureVault(): Promise<string> {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rumo-mcp-vault-"));
  await fs.cp(fixtureVaultPath, tempRoot, { recursive: true });
  return tempRoot;
}
