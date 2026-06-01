# Rumo

**A local-first financial-memory vault — packaged as a Claude Desktop Extension.**

Talk to Claude about your portfolio; Rumo records your holdings, theses, and
decisions, values your book by factor exposure, and tracks performance over
time. Your data stays in your own files on your own machine — Rumo is the
*memory layer*, never the model, and it stores no keys and makes no outbound
calls of its own.

> Rumo is a companion to the **Jawz Loop**. Jawz is the public pricing and macro
> layer; Rumo is the private memory layer you own. Live prices and macro ride on
> the separate Jawz connector — Rumo never prices anything itself.

## Install

**Easiest — download the prebuilt extension:**

1. Get `rumo.mcpb` from **https://jawz.vercel.app/rumo**.
2. Claude Desktop → **Settings → Extensions → Install** → select the file.
3. Choose a vault folder when prompted (point it at an iCloud/Dropbox folder to
   sync across devices). It auto-initializes if empty.

**Or build it from source** (see below) and install the resulting
`packages/mcp/rumo.mcpb` the same way.

## What it stores

Everything is plain Markdown + JSON in your vault folder — readable by you and
by any AI client:

- **Book** — positions, cash, NAV, factor weights (liquid/investable vs.
  illiquid net-worth).
- **Theses & decisions** — your reasoning, versioned.
- **Snapshots & EoM reports** — priced points over time → performance series.
- **Proposals** — AI-suggested changes you explicitly review and accept/reject;
  nothing becomes canonical without your sign-off.

## Tools

21 MCP tools, all annotated with read/write hints. Read-only:
`get_valued_book`, `get_book`, `get_performance`, `get_agenda`,
`diff_snapshots`, `list_references`, `resolve_reference`, and more. Writes:
`update_book`, `create_snapshot`, `create_proposal` → `review_proposal`,
`record_cashflow`, `generate_eom_report`, and more.

See [`docs/mcp-contract.md`](docs/mcp-contract.md) for the full surface and
[`docs/vault-contract.md`](docs/vault-contract.md) for the on-disk format.

## Build from source

Requires Node.js 18+ and pnpm.

```sh
pnpm install
pnpm test                 # run the test suite
pnpm build:extension      # build @rumo/core + bundle the MCP server
pnpm pack:mcpb            # → packages/mcp/rumo.mcpb (the installable extension)
```

Run the MCP server directly against a vault for development:

```sh
node packages/mcp/dist/src/cli.js --vault examples/rumo-vault
```

## Privacy

Local-first by construction: the vault is files on your machine, there is no
account, no telemetry, and no server. See [`PRIVACY.md`](PRIVACY.md).

## License

[MIT](LICENSE) © Pedro Nunes
