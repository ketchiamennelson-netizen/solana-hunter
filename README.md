# SOLANA 100X HUNTER

An AI-assisted Solana memecoin **research and alert** system. It discovers early tokens, investigates security, developer wallets, holders, liquidity, narratives and smart money, scores each opportunity out of 100 with a written explanation, and sends a small number of researched alerts to a private Telegram bot.

> **Research only.** It never buys, sells, swaps, transfers or signs anything. It never asks for or stores private keys or seed phrases. Nothing it produces is a guarantee: most memecoins go to zero, and no token is "rug-proof".

## How it works

```
 Jupiter (recent launches, pump.fun/launchpads, trending, organic) ─┐
 DexScreener (new profiles, boosts, pairs)                         ─┼─► discovery ─► market ─► security ─► developer ─► smartmoney ─► scoring ─► alerts ─► Telegram
 re-checks of young tokens that matured into the age window        ─┘        (BullMQ queues, each its own worker, retries + rate limits)
                                                   narrative (15 min) · performance (5 min) · watchlist monitor (5 min) · wallet reclassify (30 min)
```

| Engine | Source | What it does |
|---|---|---|
| Discovery | Jupiter v2, DexScreener | Collects new and trending Solana tokens, deduplicated by mint. Applies soft filters with one allowed exception; too-young tokens are re-checked once they mature. |
| Market data | DexScreener + Jupiter | Price, mcap, FDV, liquidity across all pools, volume, buys/sells, holders, organic buyers, organic-volume ratio. Saved as `token_snapshots`. |
| Security / rug detection | RugCheck + Jupiter audit + own rules | Mint and freeze authority, Token-2022 extensions, transfer fee, mutable metadata, LP lock %, holders **excluding pool accounts**, dev holdings, insider/bundle clusters, honeypot pattern, LP pulls, dev selling, wash/bot volume. Result is PASS, WARNING or REJECT. **UNKNOWN is never PASS.** |
| Developer | RugCheck, Jupiter `devMints`, own history, Helius (optional) | Rug history, serial-launch count, past outcomes, first funder, and creators who share a funder. |
| Smart money | Own observations (+ Helius) | Records top holders at each analysis, tracks entry/peak/last market cap per wallet, and classifies wallets **only after ≥8 completed outcomes, losers included**. |
| Narrative | Claude (optional) or keyword clustering, X API (optional) | Clusters recent tokens into themes and measures age, token count, competition, leader share and social growth. Classifies the stage as BRAND NEW → LOSING MOMENTUM. A catalyst counts as "verified" only when independent X data backs it. |
| Social | X API v2 (optional), DexScreener boosts | Mentions, unique authors, notable authors, bot-suspect ratio. Paid boosts are flagged as purchased attention. |
| Scoring | — | The 100-point model from the spec (20/15/15/20/10/10/5/5). Every point comes with a reason, plus a confidence level that reflects missing evidence. A security REJECT overrides any score. |
| Upside | — | 2x–100x market-cap targets, required net inflow (constant-product AMM math), and $20/$50/$100 **executable** values after fees, entry slippage and exit price impact. Bear/base/bull cases are calibrated from tracked history once n ≥ 20, otherwise labelled as assumptions. |
| Performance | DexScreener | Forward-only paper tracking of **every** scored token (alerted, qualified, rejected), with returns at 1h/6h/24h/7d/30d, drawdown, rug rate, false-positive rate and liquidity-adjusted executable returns. Dead tokens count as −100%. |

## Quick start (local)

```bash
cp .env.example .env            # fill in at least DATABASE_URL, REDIS_URL, TELEGRAM_*
npm install
npm run migrate
npm run scan:once               # live discovery + analysis of 5 candidates, prints reports
npm run scan:once -- <MINT>     # investigate one token
npm test                        # unit tests
npm run dev                     # workers + bot + dashboard
```

## Credentials you need

| Credential | Required? | Where | Without it |
|---|---|---|---|
| `TELEGRAM_BOT_TOKEN` | **Yes** for alerts | Telegram → @BotFather → `/newbot`, name it *SOLANA 100X HUNTER* | Alerts are stored in the DB only (dry-run) |
| `TELEGRAM_ALLOWED_USER_ID` | **Yes** | Telegram → @userinfobot | Bot will not start |
| PostgreSQL + Redis | **Yes** | docker-compose, Railway, or Render add-ons | — |
| `HELIUS_API_KEY` | Strongly recommended (free tier) | dashboard.helius.dev | Developer funding source / wallet links marked UNAVAILABLE; public RPC is heavily rate-limited |
| `ANTHROPIC_API_KEY` | Recommended | console.anthropic.com | Narratives use keyword clustering (noisier) |
| `X_BEARER_TOKEN` | Recommended for social/narrative signals | developer.x.com (recent search needs a **paid** tier, Basic or higher) | Social attention marked UNAVAILABLE; narrative catalysts stay "unverified"; confidence is capped |
| `BIRDEYE_API_KEY` | Optional | bds.birdeye.so | Not used for core decisions |

DexScreener, Jupiter (lite API) and RugCheck are keyless and were tested live.

## Telegram commands

`/start` `/scan` `/top` `/watchlist [add|remove MINT]` `/details MINT` `/wallets [add ADDRESS label]` `/performance [1h|6h|24h|7d|30d]` `/risk` `/settings [set KEY VALUE]` `/help`. Only `TELEGRAM_ALLOWED_USER_ID` gets a response; messages from anyone else are ignored and logged.

**Urgent alerts** go out for watched tokens when the developer sells, liquidity drops ≥30%, the top-10 holders distribute while price falls, the security classification changes, or a new critical issue appears. Opportunity alerts are deduplicated per token and classification tier.

## Important behaviour to understand

* **Expect few alerts at first.** Smart money is 15 points, and wallets need ≥8 completed outcomes before they are trusted. Social data is worth up to 2 community points plus narrative corroboration. Until both exist, realistic scores sit in the 40s–60s and the default alert threshold of 75 is rarely reached. That is deliberate: the system refuses to invent evidence. Options: add `X_BEARER_TOKEN` and Helius, let the wallet history build for 1–2 weeks, and/or lower the threshold temporarily with `/settings set alertMinScore 65`. Alerts never go to tokens scoring under 70 (verdict AVOID) or to any REJECT.
* **Filters are starting points.** `/settings` changes them at runtime. A token may miss one soft threshold (`exceptionTolerance`) and still be analysed; security checks are never skipped.
* **Every value in an alert is labelled** ✅ verified, ≈ estimate or ❔ unknown.

## Capabilities that are limited or unavailable

* **Raydium/Meteora pool-creation events** are not streamed directly. New pools are picked up through Jupiter and DexScreener aggregation, usually within a minute. Direct program-log streaming would need a Helius websocket or LaserStream plan; this is a good next addition.
* **pump.fun's own API** (`frontend-api-v3.pump.fun`) returned 404 during testing. pump.fun launches come through Jupiter's `launchpad` data instead.
* **Wallet exits** are inferred from holder snapshots ("not in top holders"), which cannot tell selling apart from dilution. Confirmed realised PnL needs Helius transaction history.
* **X/Twitter** social data exists only with a paid X API key. Nothing is scraped or fabricated.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for deployment, backups and recovery.
