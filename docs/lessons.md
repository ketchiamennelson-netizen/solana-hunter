# Lessons learned (real cases, used to tune the alert rules)

## MOONCAT, 11 Dec 2026: why the original ran and the copy did not

| At the 03:38 UTC scan | Original HrXV…ETCH | Copy 4hn2…xP7a |
|---|---|---|
| Launched | 01:01 UTC (first) | 01:57 UTC (56 min later) |
| Market cap | $535K, $796K at 03:57 | $137K, $77K at 03:57 |
| Liquidity | $70K (0.28% slippage on $100) | $33K (0.60%) |
| Holders | 3,969, growing steadily (+9%/h) | 1,224, one burst (+3,038% in 1h) |
| Project links | X post + website (etchy.fun rune page) | none |
| Organic buyers, last 6h (Jupiter) | 143, $61K organic buy volume | 50, $23K |
| Report "creator" launches | 9,740 (looks like the launchpad's shared deployer) | 138 (a person launching many coins) |

What made the difference:
1. **First mover.** The original claimed the name; the copy launched after the original was already running, to catch people searching "MOONCAT".
2. **Project links.** The original pointed to a real X post and a launchpad page; the copy had nothing.
3. **Depth over burst.** The original had twice the liquidity and a broad, steadily growing holder base. The copy's holders came in one spike, which then reversed.
4. **More real buyers.** About 3x the organic buyers and organic buy volume.

Rule changes made:
- A coin is a COPYCAT if an earlier Solana coin with the same name/ticker has a bigger market cap. Copycats get a warning with the real address and never trigger early, new-idea or momentum alerts.
- Momentum alerts need a project X or website link.
- Creator launch counts of 5,000+ are treated as a launchpad's shared deployer, not one person; 50-4,999 is still a serial launcher and blocks new-idea and momentum alerts.
