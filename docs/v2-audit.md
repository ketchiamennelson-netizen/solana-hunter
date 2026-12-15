# Phase 0 audit: existing bot vs. spec v2

Date: 15 Dec 2026. Spec: [spec-v2.md](spec-v2.md). This audit replaces the old spec as the plan of record.

## How the bot actually runs today

* The code (TypeScript, ~3,000 lines, 33 unit tests passing) is built to run as always-on workers (BullMQ + Redis + Postgres) with its own Telegram bot.
* **It is not running that way.** There is no always-on host and no `TELEGRAM_BOT_TOKEN` in `.env`. Instead, a scheduled task in a Claude cloud session runs `scripts/hourly-check.sh` once an hour. That script runs `npm run scan:once` (10 candidates), and Claude sends any alert files to Telegram through Composio.
* The container is temporary. Postgres lives in `/tmp/pgdata` and is lost when the container is replaced.

## What works (keep)

| Area | Status |
|---|---|
| Discovery | Jupiter (recent, launchpad, trending, organic) + DexScreener (profiles, boosts, pairs). Works, keyless. |
| Point-in-time snapshots | `token_snapshots` is insert-only (8,730 tokens seen, 1,741 snapshots, 397 scored since 6 Dec). Meets spec §10's never-overwrite requirement. |
| Security gate | Mint/freeze authority, Token-2022 extensions (permanent delegate, transfer hook, transfer fee), LP lock/burn, holders excluding pools, dev holdings, insider/bundle clusters, LP pulls, dev selling, bot/wash volume. PASS / WARNING / REJECT, UNKNOWN never PASS. Matches most of §6. |
| Copycat detection | Name/ticker search on DexScreener, earlier-and-bigger rule (MOONCAT lesson). |
| Explainable score | Every point has a written reason; confidence level reflects missing data. |
| Executable-value maths | Slippage and exit impact from pool depth (constant-product AMM). |
| Market weather | SOL + BTC moves, warning banner, STORM holds back risky calls (added 15 Dec). |
| Honest gaps | X/Twitter, Helius and smart money are marked UNAVAILABLE rather than faked. |

## What is broken or weak

1. **Outcome tracking never ran.** `historical_performance` has 397 rows and **0** have a 1h price. The `updatePerformance` job only runs inside the always-on workers, which are not running. Without this, spec Phases 4–5 (paper trading, learning) cannot start. **Highest priority.**
2. **Wrong market-cap window.** Discovery wants $30K–$750K; v2 wants detection at ~$5K–$15K. Most of what v2 cares about is currently filtered out.
3. **Not continuous.** One scan of 10 candidates per hour. A $10K coin can go to $100K and back inside an hour. v2 Phase 1 needs 48h of continuous running.
4. **Score is the wrong shape.**
   * Security is currently 20 of the 100 points. v2 makes it a separate gate, not part of the score.
   * Weights differ from v2: on-chain 20, smart money 20, narrative 15, organic volume acceleration 15, liquidity 10, holders 10, social 5, technical 5.
   * The alert bar should be 80, not 75.
5. **Made-up-looking upside numbers.** Alerts show theoretical 2x–100x targets and bear/base/bull cases labelled "assumption". v2 §9 requires probabilities for $20K…$1M from our own logged base rates, or "INSUFFICIENT DATA".
6. **Honeypot check is pattern-only.** It has "many buys, zero sells", but there is no actual sell simulation. v2 wants a Jupiter swap quote; the Jupiter lite API is reachable, so this is doable for free.
7. **Missing checks from §6:** sniper concentration, same-block/Jito bundles (only RugCheck's insider clusters today), deployer funding-cluster history (needs Helius).
8. **Wallet intelligence is thin.** Without Helius it only sees top-holder snapshots, which cannot prove realised PnL. v2 §4 needs transaction history. The free Helius tier would cover a lot of it.
9. **Checkpoints missing:** 5m and 15m (v2 §10), plus time-to-peak and max market cap reached.
10. **Ops:**
    * No warning when a data source goes quiet.
    * The kill switch (`alertsPaused`) exists only in the unused Telegram bot.
    * No per-hour alert cap, and no daily health or performance report.
11. **No trade log for SARS.** There is no CSV of alerts and the user's own trades in USD and ZAR (§16).
12. **Old alert types conflict with v2:**
    * MOMENTUM alerts ("pumping hard right now") go against §13 anti-FOMO, which says never recommend because something rose.
    * The NEW NARRATIVE and EARLY calls at scores 50–60 are below v2's 80 bar.

## Stack decision

Keep TypeScript + Postgres rather than rewriting in Python. It already works and is tested, and a rewrite would throw away working, verified code (§17: "preserve working functionality").

## The one hard limitation: hosting

v2 needs a process that runs all the time. This cloud session is not that: it wakes up once an hour and its disk is temporary. Free options:

| Option | Cost | Limits |
|---|---|---|
| This chat's hourly task (current) | Free | Hourly only; data lost if the container is replaced; sends depend on approval prompts. |
| GitHub Actions cron | Free (public repo: unlimited minutes; private: 2,000 min/month) | Minimum every 5 min and often delayed; needs a free hosted database (e.g. Supabase or Neon free tier) to keep data. |
| Oracle Cloud Always Free VM | Free | Truly always-on. Sign-up needs a card for identity checks (not charged), which may be a problem. |

To check before relying on any of them: current free limits on each provider's official pages (the §14 table).

## Change list (will not break what works)

* **Phase 1**
  * Run outcome tracking on every hourly scan, with 5m/15m/1h/6h/24h/7d checkpoints, max market cap and time to peak.
  * Lower the discovery window to ~$5K–$150K.
  * Log every detected token, including rejected ones.
  * Send a Telegram warning when a data source fails.
  * Daily health summary.
  * Free-tier API table, checked against official docs.
* **Phase 2**
  * Jupiter sell-quote honeypot test, sniper concentration, deployer history.
  * Test against known rugs and known good tokens, and report error rates.
* **Phase 3**
  * Move security out of the score.
  * Re-weight to v2, alert bar 80.
  * Replace the upside block with "INSUFFICIENT DATA" until enough samples exist.
* **Phase 4**
  * 4–8 weeks of shadow tracking.
  * Daily and weekly performance reports with v2 §10 metrics.
  * CSV log for SARS.
* **Phase 5**: fit a model only if it beats the rules out-of-sample.
* **Phase 6**: execution is out of scope.

Kept: security gate, copycat rule, market weather, explainable reasons, UNKNOWN-never-PASS, no keys in git.
