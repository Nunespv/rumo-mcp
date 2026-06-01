# Welcome to Rumo 🌙

Rumo is your **private investment memory**. You talk to Claude about your
portfolio — what you hold, why you hold it, what you decided — and Rumo
keeps the record. It values your book, tracks how your bets are spread, and
remembers your thinking so it's there next time.

**Your data stays yours.** Everything lives in plain files on your own computer
(or your own iCloud/Dropbox folder). Nothing is uploaded to anyone's servers —
not even ours. There's no account and no subscription to Rumo itself.

---

## What you need first

1. **Claude Desktop** — the Claude app on your Mac or PC. (Free to install;
   you sign in with your normal Claude account.)
2. **The Rumo file** — `rumo.mcpb`, which someone shared with you.
3. **Jawz** — the connector that supplies live prices and the market read.
   Rumo keeps your *book*; Jawz tells it what things are *worth*. Add it the
   same way you add Rumo (below).

---

## Install — 4 steps, no technical setup

1. Open **Claude Desktop** → **Settings** → **Extensions**.
2. **Drag `rumo.mcpb` into the window** (or click *Install Extension* and
   choose the file). Approve it when asked.
3. **Pick a vault folder** when prompted — this is where your book is saved.
   - Not sure? Just accept the default (`rumo-vault` in your home folder).
   - **Want it on your phone too?** Pick a folder inside **iCloud Drive** (or
     Dropbox). Your book then syncs to all your devices automatically — still
     only *your* cloud, never ours.
   - If the folder is empty, Rumo sets it up for you. Nothing to configure.
4. **Add Jawz** the same way (its own connector), so prices work.

That's it. No terminal, no code, no copying settings.

---

## First conversation — just talk

You don't fill in forms. You *tell Claude* what you have, and it builds your
book for you. Try opening a chat and saying something like:

> *"Set up my portfolio. I hold 2 BTC, 30 ETH, 150 shares of Rocket Lab, and an
> apartment worth about €400,000."*

Claude will record each position. Then you can ask:

- *"What's my portfolio worth right now?"* — Claude pulls live prices via Jawz
  and values your book.
- *"How is my money spread out?"* — your exposure by theme (factor).
- *"I'm thinking of selling some ETH to buy more Rocket Lab — what does that
  look like?"*
- *"Write down why I'm holding Rocket Lab."* — saves your thesis so it's there
  later.
- *"What should I look at today?"* — your open items and the latest change.

Anything you decide can be **recorded** — a decision, a thesis, a review — so
six months from now you (and Claude) remember *why*, not just *what*.

---

## How to think about it

- **Claude is the brain. Rumo is the memory. Jawz is the market data.**
  You always talk to Claude; Rumo quietly saves the record to your files;
  Jawz feeds in prices and the macro picture.
- **Liquid vs illiquid.** Tradeable things (stocks, crypto, cash) are your
  *investable book* — that's what gets the exposure analysis. Things you can't
  rebalance (a flat, an NFT, a collectible) count toward your *net worth* but
  are kept separate. Just tell Claude what something is; it sorts it.
- **It's a record, not a brokerage.** Rumo never touches your accounts or
  moves money. It only remembers what you tell it.

---

## On your phone

Rumo runs on your computer. To reach it from your phone, use the Claude
mobile app to **dispatch a session** back to your computer — the conversation
reaches your book and saves changes there. Nothing moves to the cloud; the
phone is just a window into the session on your machine. (Your computer needs
to be on for this.)

---

## If something's not working

Ask Claude in plain language — it can check for you:

- *"Is my Rumo vault set up?"* / *"Where is my book stored?"*
- *"Refresh my prices."* — re-values everything from Jawz.
- *"Show me my whole book."*

If prices come back empty, the usual cause is **Jawz isn't added yet** — add it
in Extensions (step 4) and try again.

---

## For the person helping someone install (AI assistant notes)

If you're an AI assistant walking a non-technical user through setup, here's the
ground truth so you can guide confidently:

- **Rumo is a local MCP server** packaged as a Claude Desktop extension
  (`.mcpb`). It exposes tools over the user's vault — a folder of Markdown +
  JSON files on *their* machine. It never holds data on a remote server.
- **It is the memory layer, never the model.** Reasoning is always the user's
  own Claude. Rumo only reads/writes the vault.
- **Pricing & macro come from Jawz**, a separate connector. Rumo does not
  price anything itself. If Jawz isn't connected, the book can't be valued —
  positions still record fine, they just show as unpriced. Tell the user to add
  Jawz.
- **First-run is conversational, not a wizard.** Build the book from what the
  user says using `update_book` (one call can add many positions). Then
  `create_snapshot` (with prices fetched from Jawz) to value it. There is no
  CSV step required — natural language is the input.
- **Classify holdings as you record them.** Set `factor` (the exposure theme;
  Jawz owns that vocabulary) and `liquidity` (`liquid` for tradeable, `illiquid`
  for property/NFTs/collectibles — it also auto-derives from `asset_class` like
  "NFT" or "Real Estate"). Liquid = the factored, reallocatable book; illiquid =
  net-worth only.
- **The vault auto-initializes** on first run if the chosen folder is empty —
  don't tell the user to run any init command.
- **Recording the "why" is the point.** Offer to capture theses and decisions
  (`create_proposal` → `review_proposal`) when the user makes a call, so the
  reasoning is on record for future sessions.
- **Never give investment advice.** Present facts and the user's own recorded
  reasoning; the decision is always theirs.
