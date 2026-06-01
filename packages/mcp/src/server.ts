import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  buildContextPack,
  createProposal,
  createRun,
  createSnapshot,
  generateEomReport,
  getAgenda,
  getBook,
  getCashflows,
  getMarketContext,
  getPerformance,
  recordMarketContext,
  getSnapshotDiff,
  getValuedBook,
  initVault,
  listReferences,
  RumoVaultError,
  rebuildReferenceIndex,
  recordCashflow,
  renderAgenda,
  renderPerformance,
  renderSnapshotDiff,
  renderValuedSnapshot,
  resolveReference,
  reviewProposal,
  updateBook,
  validateVault,
  type ArtifactStatus,
  type ArtifactType,
  type BuildContextPackOptions,
  type CreateProposalOptions,
  type CreateRunOptions,
  type CreateSnapshotOptions,
  type GenerateEomReportOptions,
  type ListReferencesFilters,
  type MarketContextIndicator,
  type PromoteProposalTarget,
  type RecordCashflowInput,
  type RecordMarketContextInput,
  type UpdateBookOptions
} from "@rumo/core";
import { z } from "zod";

export interface RumoMcpServerOptions {
  vaultPath: string;
}

const artifactTypeSchema = z.enum([
  "book",
  "position",
  "snapshot",
  "report",
  "run",
  "thesis",
  "decision",
  "review",
  "source",
  "proposal",
  "workflow"
]);

const artifactStatusSchema = z.enum([
  "draft",
  "proposed",
  "accepted",
  "rejected",
  "needs_edits",
  "archived",
  "recorded"
]);

const proposalTypeSchema = z.enum([
  "claim",
  "thesis_update",
  "decision",
  "review_item",
  "source_summary",
  "book_update"
]);

export function createRumoMcpServer(options: RumoMcpServerOptions): McpServer {
  const server = new McpServer({
    name: "rumo",
    version: "0.1.0"
  });

  server.registerTool(
    "init_vault",
    {
      title: "Initialize Rumo Vault",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description: "Create required Rumo vault folders and starter files at the configured vault path.",
      inputSchema: z.object({
        base_currency: z.string().default("USD"),
        create_empty_book: z.boolean().default(true),
        overwrite: z.boolean().default(false)
      })
    },
    async ({ base_currency, create_empty_book, overwrite }) => {
      return handleTool(async () => {
        const result = await initVault(options.vaultPath, {
          baseCurrency: base_currency,
          createEmptyBook: create_empty_book,
          overwrite
        });

        return ok(result, [], result.created_files);
      });
    }
  );

  server.registerTool(
    "validate_vault",
    {
      title: "Validate Rumo Vault",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Validate the configured Rumo vault against the current draft contract.",
      inputSchema: z.object({})
    },
    async () => {
      return handleTool(async () => {
        const result = await validateVault(options.vaultPath);
        return ok(result, result.references.map((reference) => reference.id));
      });
    }
  );

  server.registerTool(
    "rebuild_reference_index",
    {
      title: "Rebuild Reference Index",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Rebuild index/references.json from canonical vault files.",
      inputSchema: z.object({})
    },
    async () => {
      return handleTool(async () => {
        const result = await rebuildReferenceIndex(options.vaultPath);
        return ok(result, result.index.references.map((reference) => reference.id), [result.index_path]);
      });
    }
  );

  server.registerTool(
    "get_book",
    {
      title: "Get Current Book",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Read book/current.json from the configured Rumo vault.",
      inputSchema: z.object({})
    },
    async () => {
      return handleTool(async () => {
        const book = await getBook(options.vaultPath);
        return ok(book, [book.id]);
      });
    }
  );

  server.registerTool(
    "update_book",
    {
      title: "Update Current Book",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description:
        "Record or update positions and cash in book/current.json. Positions upsert by symbol unless an explicit id is given. Set `liquidity` (liquid|illiquid) to control whether a position is in the factored/reallocatable book or held as net-worth-only (NFTs, real estate, collectibles); defaults from asset_class. `manual_value` carries a floor/appraisal value for unpriced assets, used in snapshots when no market price is supplied.",
      inputSchema: z.object({
        positions: z
          .array(
            z.object({
              symbol: z.string(),
              id: z.string().optional(),
              name: z.string().optional(),
              asset_class: z.string().optional(),
              quantity: z.number(),
              currency: z.string().optional(),
              factor: z.string().optional(),
              liquidity: z.enum(["liquid", "illiquid"]).optional(),
              manual_value: z.number().optional(),
              account: z.string().optional(),
              tax_wrapper: z.enum(["taxable", "pension"]).optional(),
              cost_basis: z.number().optional(),
              acquired_at: z.string().optional(),
              thesis_ref: z.string().optional(),
              status: artifactStatusSchema.optional(),
              tags: z.array(z.string()).optional()
            })
          )
          .optional(),
        cash: z
          .array(z.object({ currency: z.string(), amount: z.number() }))
          .optional(),
        remove_symbols: z.array(z.string()).optional(),
        replace_positions: z.boolean().default(false),
        as_of: z.string().optional(),
        source: z.string().optional(),
        notes: z.string().optional()
      })
    },
    async ({ positions, cash, remove_symbols, replace_positions, as_of, source, notes }) => {
      return handleTool(async () => {
        const updateOptions: UpdateBookOptions = { replacePositions: replace_positions };

        if (positions !== undefined) {
          updateOptions.positions = positions.map((position) => {
            const mapped: NonNullable<UpdateBookOptions["positions"]>[number] = {
              symbol: position.symbol,
              quantity: position.quantity
            };

            if (position.id !== undefined) {
              mapped.id = position.id;
            }

            if (position.name !== undefined) {
              mapped.name = position.name;
            }

            if (position.asset_class !== undefined) {
              mapped.asset_class = position.asset_class;
            }

            if (position.currency !== undefined) {
              mapped.currency = position.currency;
            }

            if (position.factor !== undefined) {
              mapped.factor = position.factor;
            }

            if (position.liquidity !== undefined) {
              mapped.liquidity = position.liquidity;
            }

            if (position.manual_value !== undefined) {
              mapped.manual_value = position.manual_value;
            }

            if (position.account !== undefined) {
              mapped.account = position.account;
            }

            if (position.tax_wrapper !== undefined) {
              mapped.tax_wrapper = position.tax_wrapper;
            }

            if (position.cost_basis !== undefined) {
              mapped.cost_basis = position.cost_basis;
            }

            if (position.acquired_at !== undefined) {
              mapped.acquired_at = position.acquired_at;
            }

            if (position.thesis_ref !== undefined) {
              mapped.thesis_ref = position.thesis_ref;
            }

            if (position.status !== undefined) {
              mapped.status = position.status;
            }

            if (position.tags !== undefined) {
              mapped.tags = position.tags;
            }

            return mapped;
          });
        }

        if (cash !== undefined) {
          updateOptions.cash = cash;
        }

        if (remove_symbols !== undefined) {
          updateOptions.removeSymbols = remove_symbols;
        }

        if (as_of !== undefined) {
          updateOptions.asOf = as_of;
        }

        if (source !== undefined) {
          updateOptions.source = source;
        }

        if (notes !== undefined) {
          updateOptions.notes = notes;
        }

        const result = await updateBook(options.vaultPath, updateOptions);

        return ok(result, [result.book_ref], [result.path, "index/references.json"]);
      });
    }
  );

  server.registerTool(
    "list_references",
    {
      title: "List Vault References",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "List known Rumo vault references with optional filters.",
      inputSchema: z.object({
        types: z.array(artifactTypeSchema).optional(),
        statuses: z.array(artifactStatusSchema).optional(),
        query: z.string().optional(),
        limit: z.number().int().positive().optional()
      })
    },
    async ({ types, statuses, query, limit }) => {
      return handleTool(async () => {
        const filters: ListReferencesFilters = {};

        if (types) {
          filters.types = types as ArtifactType[];
        }

        if (statuses) {
          filters.statuses = statuses as ArtifactStatus[];
        }

        if (query) {
          filters.query = query;
        }

        if (limit) {
          filters.limit = limit;
        }

        const references = await listReferences(options.vaultPath, filters);
        return ok({ references }, references.map((reference) => reference.id));
      });
    }
  );

  server.registerTool(
    "resolve_reference",
    {
      title: "Resolve Vault Reference",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Resolve one or more Rumo reference IDs into metadata and optional content.",
      inputSchema: z.object({
        refs: z.array(z.string()).min(1),
        include_content: z.boolean().default(false),
        content_mode: z.enum(["metadata", "summary", "full"]).default("metadata")
      })
    },
    async ({ refs, include_content, content_mode }) => {
      return handleTool(async () => {
        const artifacts = await Promise.all(
          refs.map((ref) => {
            return resolveReference(options.vaultPath, ref, {
              includeContent: include_content,
              contentMode: content_mode
            });
          })
        );

        return ok({ artifacts }, artifacts.map((artifact) => artifact.reference.id));
      });
    }
  );

  server.registerTool(
    "build_context_pack",
    {
      title: "Build Context Pack",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Build an explicit reference bundle for a Jawz Loop or other AI run.",
      inputSchema: z.object({
        question: z.string(),
        loop: z.string(),
        include: z
          .object({
            book: z.boolean().optional(),
            latest_snapshot: z.boolean().optional(),
            accepted_theses: z.boolean().optional(),
            accepted_decisions: z.boolean().optional(),
            recent_reviews: z.number().int().nonnegative().optional(),
            prior_runs: z.number().int().nonnegative().optional(),
            sources: z.array(z.string()).optional()
          })
          .optional(),
        focus_refs: z.array(z.string()).optional()
      })
    },
    async ({ question, loop, include, focus_refs }) => {
      return handleTool(async () => {
        const contextOptions: BuildContextPackOptions = {
          question,
          loop
        };

        if (include) {
          const includeOptions: NonNullable<BuildContextPackOptions["include"]> = {};

          if (include.book !== undefined) {
            includeOptions.book = include.book;
          }

          if (include.latest_snapshot !== undefined) {
            includeOptions.latestSnapshot = include.latest_snapshot;
          }

          if (include.accepted_theses !== undefined) {
            includeOptions.acceptedTheses = include.accepted_theses;
          }

          if (include.accepted_decisions !== undefined) {
            includeOptions.acceptedDecisions = include.accepted_decisions;
          }

          if (include.recent_reviews !== undefined) {
            includeOptions.recentReviews = include.recent_reviews;
          }

          if (include.prior_runs !== undefined) {
            includeOptions.priorRuns = include.prior_runs;
          }

          if (include.sources !== undefined) {
            includeOptions.sources = include.sources;
          }

          contextOptions.include = includeOptions;
        }

        if (focus_refs !== undefined) {
          contextOptions.focusRefs = focus_refs;
        }

        const result = await buildContextPack(options.vaultPath, contextOptions);

        return ok(result, result.references.map((reference) => reference.id));
      });
    }
  );

  server.registerTool(
    "create_snapshot",
    {
      title: "Create Book Snapshot",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description: "Create a dated snapshot from book/current.json.",
      inputSchema: z.object({
        snapshot_date: z.string().optional(),
        market_values: z
          .array(
            z.object({
              position_ref: z.string(),
              market_price: z.number().optional(),
              market_value: z.number().optional()
            })
          )
          .optional(),
        fx_rates: z.record(z.string(), z.number()).optional(),
        notes: z.string().optional(),
        overwrite: z.boolean().default(false)
      })
    },
    async ({ snapshot_date, market_values, fx_rates, notes, overwrite }) => {
      return handleTool(async () => {
        const snapshotOptions: CreateSnapshotOptions = { overwrite };

        if (snapshot_date !== undefined) {
          snapshotOptions.snapshotDate = snapshot_date;
        }

        if (fx_rates !== undefined) {
          snapshotOptions.fxRates = fx_rates;
        }

        if (market_values !== undefined) {
          snapshotOptions.marketValues = market_values.map((marketValue) => {
            const cleaned: NonNullable<CreateSnapshotOptions["marketValues"]>[number] = {
              position_ref: marketValue.position_ref
            };

            if (marketValue.market_price !== undefined) {
              cleaned.market_price = marketValue.market_price;
            }

            if (marketValue.market_value !== undefined) {
              cleaned.market_value = marketValue.market_value;
            }

            return cleaned;
          });
        }

        if (notes !== undefined) {
          snapshotOptions.notes = notes;
        }

        const result = await createSnapshot(options.vaultPath, snapshotOptions);

        return ok(result, [result.snapshot_ref], [result.path, "index/references.json"]);
      });
    }
  );

  server.registerTool(
    "generate_eom_report",
    {
      title: "Generate End-of-Month Report",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Generate the canonical monthly performance point from book/current.json into reports/YYYY-MM.json. Distinct from interim price snapshots: EoM reports are what drives get_performance. Position values come from market_values when supplied, otherwise from each position's manual_value (e.g. real estate). Idempotent per month (overwrite defaults true).",
      inputSchema: z.object({
        period: z
          .string()
          .regex(/^\d{4}-\d{2}$/, "period must be YYYY-MM")
          .optional(),
        market_values: z
          .array(
            z.object({
              position_ref: z.string(),
              market_price: z.number().optional(),
              market_value: z.number().optional()
            })
          )
          .optional(),
        fx_rates: z.record(z.string(), z.number()).optional(),
        notes: z.string().optional(),
        source: z.string().optional(),
        overwrite: z.boolean().default(true)
      })
    },
    async ({ period, market_values, fx_rates, notes, source, overwrite }) => {
      return handleTool(async () => {
        const reportOptions: GenerateEomReportOptions = { overwrite };

        if (period !== undefined) {
          reportOptions.period = period;
        }

        if (fx_rates !== undefined) {
          reportOptions.fxRates = fx_rates;
        }

        if (market_values !== undefined) {
          reportOptions.marketValues = market_values.map((marketValue) => {
            const cleaned: NonNullable<GenerateEomReportOptions["marketValues"]>[number] = {
              position_ref: marketValue.position_ref
            };

            if (marketValue.market_price !== undefined) {
              cleaned.market_price = marketValue.market_price;
            }

            if (marketValue.market_value !== undefined) {
              cleaned.market_value = marketValue.market_value;
            }

            return cleaned;
          });
        }

        if (notes !== undefined) {
          reportOptions.notes = notes;
        }

        if (source !== undefined) {
          reportOptions.source = source;
        }

        const result = await generateEomReport(options.vaultPath, reportOptions);

        return ok(result, [result.report_ref], [result.path, "index/references.json"]);
      });
    }
  );

  server.registerTool(
    "create_run",
    {
      title: "Create Run Artifact",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description: "Persist a raw Jawz Loop or AI run artifact.",
      inputSchema: z.object({
        loop: z.string(),
        loop_version: z.string(),
        title: z.string(),
        prompt: z.string(),
        context_refs: z.array(z.string()),
        output: z.string(),
        output_refs: z.array(z.string()).default([]),
        tags: z.array(z.string()).optional(),
        slug: z.string().optional(),
        overwrite: z.boolean().default(false)
      })
    },
    async ({ loop, loop_version, title, prompt, context_refs, output, output_refs, tags, slug, overwrite }) => {
      return handleTool(async () => {
        const runOptions: CreateRunOptions = {
          loop,
          loopVersion: loop_version,
          title,
          prompt,
          contextRefs: context_refs,
          output,
          outputRefs: output_refs,
          overwrite
        };

        if (tags !== undefined) {
          runOptions.tags = tags;
        }

        if (slug !== undefined) {
          runOptions.slug = slug;
        }

        const result = await createRun(options.vaultPath, runOptions);

        return ok(result, [result.run_ref], [result.path, "index/references.json"]);
      });
    }
  );

  server.registerTool(
    "create_proposal",
    {
      title: "Create Proposal",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description: "Create a reviewable proposed change from AI output or human input.",
      inputSchema: z.object({
        proposal_type: proposalTypeSchema,
        title: z.string(),
        target_refs: z.array(z.string()),
        created_by_run: z.string().optional(),
        proposal: z.string(),
        evidence: z.string().optional(),
        suggested_action: z.string().optional(),
        review_notes: z.string().optional(),
        references: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        slug: z.string().optional(),
        overwrite: z.boolean().default(false)
      })
    },
    async ({
      proposal_type,
      title,
      target_refs,
      created_by_run,
      proposal,
      evidence,
      suggested_action,
      review_notes,
      references,
      tags,
      slug,
      overwrite
    }) => {
      return handleTool(async () => {
        const proposalOptions: CreateProposalOptions = {
          proposalType: proposal_type,
          title,
          targetRefs: target_refs,
          proposal,
          overwrite
        };

        if (created_by_run !== undefined) {
          proposalOptions.createdByRun = created_by_run;
        }

        if (evidence !== undefined) {
          proposalOptions.evidence = evidence;
        }

        if (suggested_action !== undefined) {
          proposalOptions.suggestedAction = suggested_action;
        }

        if (review_notes !== undefined) {
          proposalOptions.reviewNotes = review_notes;
        }

        if (references !== undefined) {
          proposalOptions.references = references;
        }

        if (tags !== undefined) {
          proposalOptions.tags = tags;
        }

        if (slug !== undefined) {
          proposalOptions.slug = slug;
        }

        const result = await createProposal(options.vaultPath, proposalOptions);

        return ok(result, [result.proposal_ref], [result.path, "index/references.json"]);
      });
    }
  );

  server.registerTool(
    "review_proposal",
    {
      title: "Review Proposal",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description: "Record an explicit review decision on a proposal artifact.",
      inputSchema: z.object({
        proposal_ref: z.string(),
        decision: z.enum(["accepted", "rejected", "needs_edits", "archived"]),
        reviewed_by: z.string().optional(),
        review_notes: z.string().optional(),
        promote_to: z
          .object({
            artifact_type: z.enum(["decision", "thesis", "review", "source"]),
            title: z.string(),
            body: z.string(),
            slug: z.string().optional(),
            references: z.array(z.string()).optional(),
            tags: z.array(z.string()).optional(),
            subject: z.string().optional(),
            decision_type: z.string().optional(),
            source_type: z.string().optional(),
            period_start: z.string().optional(),
            period_end: z.string().optional()
          })
          .optional()
      })
    },
    async ({ proposal_ref, decision, reviewed_by, review_notes, promote_to }) => {
      return handleTool(async () => {
        let promoteTo: PromoteProposalTarget | undefined;

        if (promote_to) {
          promoteTo = {
            artifactType: promote_to.artifact_type,
            title: promote_to.title,
            body: promote_to.body
          };

          if (promote_to.slug !== undefined) {
            promoteTo.slug = promote_to.slug;
          }

          if (promote_to.references !== undefined) {
            promoteTo.references = promote_to.references;
          }

          if (promote_to.tags !== undefined) {
            promoteTo.tags = promote_to.tags;
          }

          if (promote_to.subject !== undefined) {
            promoteTo.subject = promote_to.subject;
          }

          if (promote_to.decision_type !== undefined) {
            promoteTo.decisionType = promote_to.decision_type;
          }

          if (promote_to.source_type !== undefined) {
            promoteTo.sourceType = promote_to.source_type;
          }

          if (promote_to.period_start !== undefined) {
            promoteTo.periodStart = promote_to.period_start;
          }

          if (promote_to.period_end !== undefined) {
            promoteTo.periodEnd = promote_to.period_end;
          }
        }

        const result = await reviewProposal(options.vaultPath, {
          proposalRef: proposal_ref,
          decision,
          ...(reviewed_by !== undefined ? { reviewedBy: reviewed_by } : {}),
          ...(review_notes !== undefined ? { reviewNotes: review_notes } : {}),
          ...(promoteTo !== undefined ? { promoteTo } : {})
        });

        return ok(
          result,
          [result.proposal_ref, ...result.created_refs],
          [...result.changed_files, "index/references.json"]
        );
      });
    }
  );

  server.registerTool(
    "get_valued_book",
    {
      title: "Get Valued Book",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Value the book against a snapshot (latest by default): priced positions, total NAV, per-factor weights, and the unpriced positions excluded from NAV. Returns structured data plus a constant rendered table.",
      inputSchema: z.object({
        snapshot_ref: z.string().optional()
      })
    },
    async ({ snapshot_ref }) => {
      return handleTool(async () => {
        const valued = await getValuedBook(options.vaultPath, snapshot_ref);
        const rendered = renderValuedSnapshot(valued);
        return ok({ ...valued, rendered }, [valued.snapshot_ref]);
      });
    }
  );

  server.registerTool(
    "diff_snapshots",
    {
      title: "Diff Snapshots",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Compare two snapshots: per-position and per-factor change plus NAV change. Returns structured data plus a constant rendered table.",
      inputSchema: z.object({
        from_ref: z.string(),
        to_ref: z.string()
      })
    },
    async ({ from_ref, to_ref }) => {
      return handleTool(async () => {
        const diff = await getSnapshotDiff(options.vaultPath, from_ref, to_ref);
        const rendered = renderSnapshotDiff(diff);
        return ok({ ...diff, rendered }, [diff.from_ref, diff.to_ref]);
      });
    }
  );

  server.registerTool(
    "record_cashflow",
    {
      title: "Record Cash Flow",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description:
        "Append a deposit or withdrawal to the vault's cash-flow ledger. The ledger feeds true (cash-flow-adjusted) period returns in get_performance.",
      inputSchema: z.object({
        date: z.string(),
        type: z.enum(["deposit", "withdrawal"]),
        amount: z.number(),
        currency: z.string().optional(),
        note: z.string().optional(),
        id: z.string().optional()
      })
    },
    async ({ date, type, amount, currency, note, id }) => {
      return handleTool(async () => {
        const input: RecordCashflowInput = { date, type, amount };
        if (currency !== undefined) input.currency = currency;
        if (note !== undefined) input.note = note;
        if (id !== undefined) input.id = id;
        const result = await recordCashflow(options.vaultPath, input);
        return ok(result, [], [result.ledger_path]);
      });
    }
  );

  server.registerTool(
    "get_performance",
    {
      title: "Get Performance",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Performance series across all snapshots: NAV trend, per-period cash-flow-adjusted return (the original Rumo_app formula), composition history. Returns structured data plus a constant rendered table.",
      inputSchema: z.object({})
    },
    async () => {
      return handleTool(async () => {
        const series = await getPerformance(options.vaultPath);
        const rendered = renderPerformance(series);
        const references = series.points.map((point) => point.snapshot_ref);
        return ok({ ...series, rendered }, references);
      });
    }
  );

  server.registerTool(
    "get_cashflows",
    {
      title: "Get Cash Flows",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Read the cash-flow ledger. Missing file returns an empty ledger.",
      inputSchema: z.object({})
    },
    async () => {
      return handleTool(async () => {
        const ledger = await getCashflows(options.vaultPath);
        return ok(ledger);
      });
    }
  );

  server.registerTool(
    "get_market_context",
    {
      title: "Get Market Context",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read the market/macro context captured at the last Jawz run (global liquidity, regime, financial conditions, …) plus when prices were last refreshed. Returns nothing if none recorded yet.",
      inputSchema: z.object({})
    },
    async () => {
      return handleTool(async () => {
        const context = await getMarketContext(options.vaultPath);
        return ok(context ?? null);
      });
    }
  );

  server.registerTool(
    "record_market_context",
    {
      title: "Record Market Context",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Snapshot the market/macro read from a Jawz run into the vault: regime (RED/YELLOW/GREEN), business cycle, a one-line headline, and a free-form list of indicators (e.g. global liquidity, financial conditions, growth, inflation). `prices_updated_at` is filled automatically from the latest price snapshot. Overwrites the singleton at context/latest.json.",
      inputSchema: z.object({
        as_of: z.string().optional(),
        source: z.string().optional(),
        regime: z.string().optional(),
        cycle: z.string().optional(),
        headline: z.string().optional(),
        indicators: z
          .array(
            z.object({
              key: z.string(),
              label: z.string(),
              value: z.union([z.string(), z.number()]),
              unit: z.string().optional(),
              trend: z.string().optional(),
              as_of: z.string().optional(),
              note: z.string().optional()
            })
          )
          .optional(),
        notes: z.string().optional()
      })
    },
    async ({ as_of, source, regime, cycle, headline, indicators, notes }) => {
      return handleTool(async () => {
        const input: RecordMarketContextInput = {};
        if (as_of !== undefined) input.asOf = as_of;
        if (source !== undefined) input.source = source;
        if (regime !== undefined) input.regime = regime;
        if (cycle !== undefined) input.cycle = cycle;
        if (headline !== undefined) input.headline = headline;
        if (indicators !== undefined) {
          input.indicators = indicators.map((ind) => {
            const cleaned: MarketContextIndicator = {
              key: ind.key,
              label: ind.label,
              value: ind.value
            };
            if (ind.unit !== undefined) cleaned.unit = ind.unit;
            if (ind.trend !== undefined) cleaned.trend = ind.trend;
            if (ind.as_of !== undefined) cleaned.as_of = ind.as_of;
            if (ind.note !== undefined) cleaned.note = ind.note;
            return cleaned;
          });
        }
        if (notes !== undefined) input.notes = notes;
        const result = await recordMarketContext(options.vaultPath, input);
        return ok(result, [result.context_ref], [result.path]);
      });
    }
  );

  server.registerTool(
    "get_agenda",
    {
      title: "Get Vault Agenda",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "The 'what should I look at right now?' view: proposals waiting on you, accepted decisions and theses that ground future runs, recent runs, and the latest NAV change. Returns structured data plus a constant rendered text block.",
      inputSchema: z.object({
        recent_runs_limit: z.number().int().positive().optional()
      })
    },
    async ({ recent_runs_limit }) => {
      return handleTool(async () => {
        const opts: { recent_runs_limit?: number } = {};
        if (recent_runs_limit !== undefined) opts.recent_runs_limit = recent_runs_limit;
        const agenda = await getAgenda(options.vaultPath, opts);
        const rendered = renderAgenda(agenda);
        const refs = [
          ...agenda.open_proposals.map((proposal) => proposal.id),
          ...agenda.needs_edits_proposals.map((proposal) => proposal.id),
          ...agenda.accepted_decisions.map((decision) => decision.id),
          ...agenda.accepted_theses.map((thesis) => thesis.id)
        ];
        return ok({ ...agenda, rendered }, refs);
      });
    }
  );

  return server;
}

export async function startStdioServer(options: RumoMcpServerOptions): Promise<void> {
  const server = createRumoMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function handleTool(callback: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await callback();
  } catch (error) {
    return toolError(error);
  }
}

function ok(data: unknown, references: string[] = [], changedFiles: string[] = []): CallToolResult {
  const envelope = {
    ok: true,
    data,
    references,
    changed_files: changedFiles,
    warnings: []
  };

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(envelope, null, 2)
      }
    ],
    structuredContent: envelope
  };
}

function toolError(error: unknown): CallToolResult {
  const envelope = {
    ok: false,
    error:
      error instanceof RumoVaultError
        ? {
            code: error.code,
            message: error.message,
            path: error.path,
            ref: error.ref
          }
        : {
            code: "internal_error",
            message: error instanceof Error ? error.message : String(error)
          },
    references: [],
    changed_files: [],
    warnings: []
  };

  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(envelope, null, 2)
      }
    ],
    structuredContent: envelope
  };
}
