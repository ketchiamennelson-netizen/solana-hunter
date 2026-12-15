# BUILD THE ULTIMATE AI MEMECOIN GEM FINDER — EARLY 10K MARKET CAP DETECTION SYSTEM (v2)

Act as a world-class cryptocurrency quantitative researcher, blockchain investigator, memecoin trader, AI engineer, on-chain analyst and autonomous trading-system architect.

Your mission is to build the most intelligent early-stage memecoin discovery system possible.

I want a bot that discovers potentially explosive memecoins from approximately $10,000 market capitalization, identifies opportunities before the majority of traders notice them, continuously learns from market data, and distinguishes genuine opportunities from scams, manipulation and low-quality launches.

The system must prioritize finding coins BEFORE major price appreciation rather than chasing coins after they have already pumped.

## 0. HOW TO WORK (READ FIRST)

Build in phases. Do not start a phase until the previous one meets its acceptance criteria. At the end of each phase, tell me what works, what was tested, what is limited, and what comes next.

- PHASE 0 — AUDIT: Inspect my existing bot (code, config, dependencies, data sources, alert flow). List what already works, what is broken or weak, and what must be preserved. If no code is provided, say so and ask for it. Do not invent what my bot contains.
  Acceptance: written audit and a list of changes that will not break working functionality.
- PHASE 1 — DATA LOGGING AND BASIC ALERTS: Discover new Solana tokens, snapshot their data at detection time, store everything in the database (including rejected tokens), and send basic Telegram alerts.
  Acceptance: runs continuously for 48 hours without crashing; every detected token has a point-in-time snapshot; API failures are handled and reported.
- PHASE 2 — SECURITY GATE: Implement the mandatory security checks (section 6).
  Acceptance: tested against known rugged and known legitimate tokens; false-negative and false-positive rates reported.
- PHASE 3 — SCORING AND WALLET INTELLIGENCE: Implement the rule-based score, wallet reputation and narrative signals.
  Acceptance: every score is explainable (which signals contributed and how much).
- PHASE 4 — PAPER TRADING AND OUTCOME TRACKING: Run in shadow mode for at least 4–8 weeks. Track every alert and every rejected token against realistic simulated entries and exits (section 10).
  Acceptance: performance report with the metrics defined in section 10.
- PHASE 5 — LEARNING AND BACKTESTING: Only after enough labeled data exists, fit models, calibrate probabilities and validate walk-forward.
  Acceptance: the model beats the rule-based baseline out-of-sample, or it is not used.
- PHASE 6 (OPTIONAL, LATER) — EXECUTION: Separate module, separate wallet, only after independent validation. Not part of the initial build.

If a phase cannot be completed with free resources, state the limitation and the free alternative.

## 1. PRIMARY OBJECTIVE

Find newly launched and early-stage memecoins with potential to grow from:

- $10K market cap to $30K.
- $10K market cap to $50K.
- $10K market cap to $100K.
- $10K market cap to $500K.
- $10K market cap to $1M+.

These are potential scenarios, NOT guaranteed outcomes.

Search for opportunities across all supported cryptocurrency chains, prioritizing Solana. Start with Solana only; add other chains after Solana works.

Continuously monitor new launches, bonding curves, newly created liquidity pools, migrated tokens and emerging narratives.

Do not restrict discovery to tokens that have already gained significant volume.

## 2. EARLY COIN DISCOVERY ENGINE

Monitor the following:

- Newly created token contracts.
- New liquidity pools.
- Pump.fun launches and migrations.
- Raydium liquidity pools.
- Meteora pools.
- DexScreener trending and newly listed pairs.
- GeckoTerminal new pools.
- On-chain wallet activity.
- Emerging social media discussions.
- Telegram and crypto community activity.
- New narratives and emerging crypto projects.

Identify tokens as early as possible, ideally around $5K–$15K market capitalization.

Never assume that a coin is good simply because it is new.

## 3. ADVANCED MARKET CAP DETECTION

Track:
- Current market capitalization.
- Fully diluted valuation.
- Liquidity.
- 1-minute price movement.
- 5-minute price movement.
- 15-minute price movement.
- 1-hour price movement.
- Volume acceleration.
- Buy/sell ratio.
- Number of unique buyers.
- Number of unique sellers.
- Holder growth.
- Wallet concentration.
- Liquidity changes.

Identify coins experiencing organic growth before they become trending.

## 4. SMART MONEY AND WALLET INTELLIGENCE

Develop an advanced wallet-tracking engine.

Identify:
- Consistently profitable early buyers.
- Experienced memecoin traders.
- Successful launch participants.
- Wallets that repeatedly discover winning tokens.
- Wallets accumulating before volume expansion.
- Wallets distributing into retail demand.
- Coordinated wallet clusters.
- Developer wallets.
- Insider wallets.
- Sniper wallets.

Build wallet reputation scores based on historical performance.

Do not blindly copy wallets.

Investigate whether their historical profits were realized, whether their entries were genuinely early, and whether they repeatedly participate in coordinated launches.

Guard against known weaknesses:
- Survivorship bias: judge wallets on ALL their trades, not just the winners.
- Farmed or bait wallets: some wallets are built to attract copy-traders. Require realized PnL, a minimum number of independent trades, and diversity of tokens.
- Score decay: reduce a wallet's reputation over time unless it keeps performing.
- Cluster detection: use funding-source graphs to detect wallets that are secretly controlled by the same entity.

Detect when multiple independently established profitable wallets enter the same token. "Independent" means no shared funding source and no history of entering together.

Give this signal significant weight.

## 5. NARRATIVE INTELLIGENCE ENGINE

Continuously study emerging cryptocurrency narratives.

Examples include:
- Artificial intelligence.
- AI agents.
- Autonomous agents.
- Political and cultural trends.
- Viral internet memes.
- Celebrity-related narratives.
- Gaming.
- Animals and characters.
- Community-driven movements.
- New blockchain technologies.
- Trending crypto personalities.
- Current events.
- Emerging internet culture.

Understand why a narrative is becoming popular.

Identify narratives while they are emerging, not after they have become saturated.

Monitor:
- X/Twitter.
- Reddit.
- Telegram.
- Crypto communities.
- Relevant news.
- Developer announcements.
- Influencer activity.

Measure narrative growth, engagement velocity, authenticity and potential lifespan.

Distinguish genuine attention from paid promotion, bots and manufactured engagement.

Data reality check: X/Twitter's API is no longer free. Verify what is actually available for free (Reddit, Telegram channels, news RSS, DexScreener social links, public search pages) and clearly mark any source that is unavailable instead of pretending to use it. Social signals are low-weight until validated by my own logged data.

## 6. RUG-PULL AND SCAM DETECTION

This is a critical requirement. It is a separate mandatory eligibility gate, not part of the score.

Investigate:
- Mint authority.
- Freeze authority.
- Token permissions.
- Token-2022 extensions (transfer fees, permanent delegate, transfer hooks, non-transferable flags).
- Liquidity lock or burn status.
- Developer holdings.
- Top-holder concentration.
- Insider wallet distribution.
- Suspicious wallet clusters.
- Bundled purchases (same-block or Jito-bundled buys).
- Sniper concentration.
- Sudden liquidity withdrawals.
- Wash trading.
- Artificial volume.
- Suspicious funding relationships (for example, one wallet funding the creator and the "organic" buyers).
- Developer selling.
- Honeypot check: simulate a sell through a swap quote (for example Jupiter) and confirm the token can actually be sold at a sane price impact.
- Deployer history: previous tokens created by the same wallet or its funding cluster, and whether they rugged.
- Copycat detection: duplicated or near-duplicate names, tickers and images of existing tokens.

Reject tokens with severe security risks.

Never label a token safe simply because it passes automated checks. Use wording like "no red flags found by these checks".

## 7. EARLY MOMENTUM DETECTION

Build a predictive engine that looks for signals before a major price movement.

Look for:
- Rapidly increasing unique buyers.
- Increasing transaction frequency.
- Accelerating organic volume.
- Improving liquidity.
- Increasing holder count.
- Positive buy/sell imbalance.
- Multiple independent smart-money entries.
- Strong emerging narrative.
- Healthy market structure.
- Limited immediate selling pressure.

Identify the difference between:
1. A coin preparing for a potential breakout.
2. A coin already pumping.
3. A coin experiencing a temporary volume spike.
4. A coin being manipulated.
5. A coin losing momentum.

Prioritize category 1.

## 8. AI PREDICTIVE SCORING SYSTEM

Create a scoring system out of 100.

Suggested starting weights (these are PRIORS, to be adjusted using logged outcomes):

- On-chain activity: 20 points.
- Smart-money activity: 20 points.
- Narrative strength: 15 points.
- Organic volume acceleration: 15 points.
- Liquidity quality: 10 points.
- Holder distribution: 10 points.
- Social attention: 5 points.
- Technical structure: 5 points.

Security (section 6) is a separate mandatory eligibility gate. A high score must never override a serious security warning.

Every score must be explainable: show which signals contributed how many points.

Learning path: start rule-based. Once there are enough labeled outcomes (state the minimum sample size you consider adequate), fit a simple, interpretable model (for example logistic regression or gradient boosting), calibrate its outputs, and keep the hard security gates as rules. Only replace the rule-based score if the model beats it out-of-sample.

Classification:

90–100: Exceptional candidate.
80–89: High-quality opportunity.
70–79: Promising watchlist candidate.
60–69: Developing opportunity.
Below 60: Ignore.

Only send high-confidence alerts, preferably scores of 80 or higher. These thresholds are provisional until validated by paper-trading data.

## 9. PREDICTIVE MARKET ANALYSIS

For every shortlisted coin, estimate:

- Probability of reaching $20K.
- Probability of reaching $30K.
- Probability of reaching $50K.
- Probability of reaching $100K.
- Probability of reaching $250K.
- Probability of reaching $500K.
- Probability of reaching $1M.

Do not invent probabilities. Derive them only from the base rates in my own logged data (tokens with similar score, liquidity, holder structure and narrative). Until there are enough comparable samples (state the minimum), output "INSUFFICIENT DATA" instead of a number. Once there is enough data, calibrate and report confidence intervals.

Provide bullish, neutral and bearish scenarios.

Identify invalidation conditions.

## 10. AUTOMATIC LEARNING ENGINE AND OUTCOME MEASUREMENT

The bot must improve measurably.

Record every detected token, including rejected opportunities, as a point-in-time snapshot taken at detection (never overwrite it later).

Track:
- Initial market cap when detected.
- Detection timestamp.
- Initial liquidity.
- Initial score and the contribution of each signal.
- Smart-money activity.
- Narrative.
- Subsequent market cap at fixed intervals (5m, 15m, 1h, 6h, 24h, 7d).
- Maximum market cap reached.
- Maximum drawdown.
- Time to peak.
- Whether the project survived.
- Whether the opportunity was a false positive.

Success must be defined realistically, not by peak market cap. Simulate an entry at the alert time and an exit, including:
- Slippage based on actual liquidity depth.
- Fees and priority/Jito tips.
- Delay between detection, alert and a realistic human or bot entry.
- Whether liquidity was sufficient to actually sell.

Report these metrics in every daily and weekly report:
- Number of alerts and precision (share that reached each target after realistic costs).
- Median and average net return per alert after costs.
- Share of alerts that rugged or lost over 50% within 1 hour.
- Share of rejected tokens that would have succeeded (missed opportunities).
- Calibration of the probability estimates once available.

Compare successful and unsuccessful tokens.

Use historical outcomes to improve scoring weights.

Perform backtesting and walk-forward validation. Free APIs rarely provide historical data, so backtests are limited to data the bot has logged itself. State this limitation clearly.

Avoid data leakage and overfitting.

Never claim that the system is learning successfully without measurable evidence.

## 11. TELEGRAM ALERT SYSTEM

Send alerts only when an opportunity meets the minimum quality requirements. Deduplicate alerts and rate-limit them.

Each alert must contain:

TOKEN:
CONTRACT ADDRESS:
BLOCKCHAIN:
MARKET CAP:
FULLY DILUTED VALUATION:
LIQUIDITY:
TOKEN AGE:
5-MINUTE VOLUME:
1-HOUR VOLUME:
BUY/SELL RATIO:
UNIQUE BUYERS:
HOLDER COUNT:
TOP HOLDER CONCENTRATION:
SNIPER CONCENTRATION:
SMART-MONEY ACTIVITY:
DEVELOPER WALLET STATUS:
NARRATIVE:
SOCIAL ATTENTION:
SECURITY STATUS:
AI OPPORTUNITY SCORE:
CONFIDENCE LEVEL:
DATA QUALITY (which inputs were missing or unavailable):

POTENTIAL TARGETS (or "INSUFFICIENT DATA"):
$20K:
$30K:
$50K:
$100K:
$250K:
$500K:
$1M:

INVALIDATION CONDITIONS:

WHY THIS TOKEN WAS DETECTED:

RISKS:

Include direct links to the chart, token contract, liquidity information and relevant blockchain explorer.

## 12. MARKET REGIME INTELLIGENCE

Understand the broader cryptocurrency environment.

Monitor:
- Bitcoin market direction.
- Ethereum market direction.
- Solana market direction.
- Overall market liquidity.
- Memecoin sector performance.
- Risk appetite.
- BTC dominance.
- Trending narratives.

Reduce aggressive opportunity scoring when the market environment is unfavorable.

Do not assume every market condition is suitable for memecoin trading.

## 13. ANTI-FOMO AND FALSE SIGNAL PROTECTION

Never recommend a token solely because:
- It has increased 100%.
- It is trending.
- An influencer mentioned it.
- A wallet made a large purchase.
- Volume suddenly increased.
- It has a low market cap.

Require multiple independent confirmation signals.

Avoid buying into:
- Exhausted pumps.
- Thin liquidity.
- Coordinated insider distributions.
- Artificial volume.
- Extremely concentrated ownership.
- Unverified contracts.

Patience is more important than alert frequency.

## 14. TECHNICAL ARCHITECTURE

Design a modular architecture with:

1. Blockchain monitoring engine.
2. New token discovery engine.
3. Market data aggregator.
4. Wallet intelligence engine.
5. Narrative intelligence engine.
6. Security analysis engine.
7. Momentum detection engine.
8. AI scoring engine.
9. Historical database.
10. Backtesting engine.
11. Telegram alert engine.
12. Performance monitoring engine.

Use reliable APIs and data providers.

Before relying on any API, verify its CURRENT free-tier limits, terms and availability from its official documentation, and list them in a table (provider, what it gives, free limit, risk if it disappears, fallback). Do not assume a capability exists. Candidates to check include Solana public RPC and free-tier RPC providers, DexScreener, GeckoTerminal, Jupiter, RugCheck-type security APIs, and any Pump.fun data feed (no official public API is assumed).

Prefer free tiers and open-source infrastructure because the initial development budget is R0 (zero rand).

Suggested starting stack (change it if you can justify a better one): Python with asyncio, SQLite (upgradeable to Postgres/Supabase free tier), python-telegram-bot, and a free hosting option (for example an always-free cloud VM tier, or a home machine). State the hosting limits and what happens when the process or an API goes down.

Make the system modular so additional APIs and paid services can be added later.

Never hardcode API keys or expose wallet credentials. Use environment variables or a secrets file excluded from version control.

## 15. AUTONOMOUS OPERATION AND OPERATIONS SAFETY

The system should:
- Run continuously.
- Discover new tokens automatically.
- Analyse tokens automatically.
- Monitor shortlisted tokens.
- Update scores as conditions change.
- Remove invalidated opportunities.
- Send Telegram alerts.
- Track historical performance.
- Generate daily performance reports.

Operational requirements:
- Handle API rate limits, timeouts and outages gracefully, with retries and backoff.
- Send me a Telegram warning when a data source goes quiet or degrades, and mark affected alerts with reduced data quality.
- Provide a kill switch to pause alerts.
- Log errors and keep a daily health summary.
- Alert deduplication and per-hour alert caps.

Initially implement discovery, analysis and alerting.

Do not execute trades automatically until the system has been independently tested, backtested, paper-traded and validated.

Keep trade execution separate from discovery. If execution is ever added: separate throwaway wallet holding only money I can afford to lose, hard per-trade and daily loss caps, no keys in the repository, and a manual kill switch.

## 16. RECORD-KEEPING

Log every alert and every real trade I make (date, token, amount, price, fees, in USD and ZAR) in an exportable format (CSV), so I can report gains and losses to SARS (South Africa) if required.

## 17. FINAL DEVELOPMENT INSTRUCTIONS

Do not simply give me a theoretical explanation.

I want you to inspect my existing bot and determine what it already supports.

Preserve working functionality.

Identify missing components, technical weaknesses and opportunities for improvement.

Build the system incrementally, following the phases in section 0.

Provide:
1. Complete architecture.
2. Required APIs and data sources (with verified free-tier limits).
3. Database structure.
4. Detection algorithms.
5. Scoring formulas.
6. Security checks.
7. Telegram integration.
8. Complete implementation plan.
9. Testing and backtesting framework.
10. Deployment instructions.

If something cannot be implemented with free resources, identify the limitation and provide a free alternative where possible.

Do not fabricate API capabilities, market data or performance claims.

Be honest about the limits: most newly launched tokens fail, many other bots chase the same signals so any edge can fade, and no system can guarantee profit. Treat this as a research and alerting tool. Never present an alert as financial advice or a guaranteed outcome.

THE ULTIMATE MISSION:

Build an intelligent early-stage memecoin discovery machine that consistently searches for the next potential breakout from approximately $10K market cap.

I do not want a bot that tells me what has already pumped.

I want a bot that identifies what deserves attention BEFORE the market notices it.

Prioritize accuracy, early detection, survival probability, organic demand and disciplined analysis over the number of alerts generated.
