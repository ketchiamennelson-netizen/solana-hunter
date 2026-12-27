import { query } from '../db/pool.js';
import type { HolderView } from './security.js';
import { mapLimit } from '../lib/util.js';

/**
 * Smart-money tracking built on verifiable observations:
 *  1. Every security analysis records the token's top non-pool holders (wallet_transactions: holding_snapshot).
 *  2. wallet_performance tracks each wallet's first observed entry market cap and subsequent token outcome.
 *  3. Classification only happens after enough completed outcomes (anti-survivorship: losers count too).
 * Holding snapshots cannot prove an exit (a wallet can drop out of the top-20 by selling OR by others buying);
 * exits are marked "not_in_top_holders" unless transaction-level data (Helius) confirms a sale.
 */
export async function recordHolders(mint: string, holders: HolderView[], marketCap: number | null, ageHours: number | null, creator: string | null) {
  const now = new Date();
  const top = holders.slice(0, 20);
  const owners = new Set(top.map((h) => h.owner));
  await mapLimit(top, 6, async (h) => {
    await query(`INSERT INTO wallet_transactions (wallet, mint, observed_at, kind, pct_supply, market_cap_at, source)
      VALUES ($1,$2,$3,'holding_snapshot',$4,$5,'rugcheck_top_holders')`, [h.owner, mint, now, h.pct, marketCap]);
    const early = (ageHours !== null && ageHours <= 6) || (marketCap !== null && marketCap <= 100_000);
    await query(`INSERT INTO wallet_performance (wallet, mint, first_seen_at, entry_market_cap, last_market_cap, peak_market_cap, entry_pct_supply, last_pct_supply, is_early, status)
      VALUES ($1,$2,$3,$4,$4,$4,$5,$5,$6,'holding')
      ON CONFLICT (wallet, mint) DO UPDATE SET last_market_cap=EXCLUDED.last_market_cap,
        peak_market_cap=GREATEST(wallet_performance.peak_market_cap, EXCLUDED.last_market_cap),
        last_pct_supply=EXCLUDED.last_pct_supply,
        status=CASE WHEN EXCLUDED.last_pct_supply < wallet_performance.entry_pct_supply*0.5 THEN 'reduced' ELSE 'holding' END,
        unrealised_multiple=CASE WHEN wallet_performance.entry_market_cap>0 THEN EXCLUDED.last_market_cap/wallet_performance.entry_market_cap END,
        holding_minutes=EXTRACT(EPOCH FROM (now()-wallet_performance.first_seen_at))/60, updated_at=now()`,
      [h.owner, mint, now, marketCap, h.pct, early]);
    await query(`INSERT INTO tracked_wallets (address, insider_flags, classification) VALUES ($1,$2,$3)
      ON CONFLICT (address) DO UPDATE SET insider_flags = tracked_wallets.insider_flags + EXCLUDED.insider_flags, updated_at=now()`,
      [h.owner, h.insider ? 1 : 0, creator && h.owner === creator ? 'DEVELOPER_LINKED' : 'UNCLASSIFIED']);
  });
  // Wallets previously holding but no longer in top holders
  await query(`UPDATE wallet_performance SET status='not_in_top_holders', exit_market_cap=COALESCE(exit_market_cap,$3),
      realised_multiple=CASE WHEN entry_market_cap>0 AND realised_multiple IS NULL THEN $3/entry_market_cap ELSE realised_multiple END, updated_at=now()
    WHERE mint=$1 AND status IN ('holding','reduced') AND NOT (wallet = ANY($2))`, [mint, [...owners], marketCap]);
}

/** Classification thresholds — deliberately conservative. */
export const SM_RULES = { minOutcomesForVerified: 8, verifiedWinRate: 0.4, minWinsForVerified: 4, minEarlyForSpecialist: 5, minWinsForSpecialist: 2, speculatorLossRate: 0.6, winMultiple: 3, lossMultiple: 0.3 };

export function classifyWallet(w: { outcomes: number; wins: number; losses: number; early: number; insiderFlags: number; devLinked: boolean }): string {
  if (w.devLinked) return 'DEVELOPER_LINKED';
  if (w.insiderFlags >= 2) return 'POTENTIAL_INSIDER';
  if (w.outcomes >= SM_RULES.minOutcomesForVerified && w.wins >= SM_RULES.minWinsForVerified && w.wins / w.outcomes >= SM_RULES.verifiedWinRate) return 'VERIFIED_PERFORMER';
  if (w.early >= SM_RULES.minEarlyForSpecialist && w.wins >= SM_RULES.minWinsForSpecialist) return 'EARLY_ENTRY_SPECIALIST';
  if (w.outcomes >= 5 && w.losses / w.outcomes >= SM_RULES.speculatorLossRate) return 'HIGH_RISK_SPECULATOR';
  return 'UNCLASSIFIED';
}

/** Periodic re-classification of all observed wallets from token outcomes. */
export async function reclassifyWallets() {
  const rows = await query<any>(`
    SELECT wp.wallet,
      count(*) FILTER (WHERE hp.ret_24h IS NOT NULL OR hp.rugged)::int AS outcomes,
      count(*) FILTER (WHERE wp.peak_market_cap >= wp.entry_market_cap * $1)::int AS wins,
      count(*) FILTER (WHERE hp.rugged OR (wp.last_market_cap <= wp.entry_market_cap * $2))::int AS losses,
      count(*) FILTER (WHERE wp.is_early)::int AS early,
      count(*)::int AS observed,
      bool_or(EXISTS (SELECT 1 FROM tokens t WHERE t.creator = wp.wallet)) AS is_creator,
      max(tw.insider_flags) AS insider_flags, bool_or(tw.classification='DEVELOPER_LINKED') AS dev_linked
    FROM wallet_performance wp
    LEFT JOIN historical_performance hp ON hp.mint = wp.mint
    LEFT JOIN tracked_wallets tw ON tw.address = wp.wallet
    WHERE tw.source IS DISTINCT FROM 'manual'
    GROUP BY wp.wallet`, [SM_RULES.winMultiple, SM_RULES.lossMultiple]);
  // One bulk update per 2,000 wallets: one query per wallet took longer than the scan's whole time limit.
  let changed = 0;
  for (let i = 0; i < rows.length; i += 2000) {
    const part = rows.slice(i, i + 2000);
    const cls = part.map((r) => classifyWallet({ outcomes: r.outcomes, wins: r.wins, losses: r.losses, early: r.early, insiderFlags: r.insider_flags ?? 0, devLinked: !!(r.dev_linked || r.is_creator) }));
    const res = await query(`UPDATE tracked_wallets t SET classification=v.cls, tokens_observed=v.observed, winners=v.wins, losers=v.losses,
        early_entries=v.early, updated_at=now()
      FROM unnest($1::text[], $2::text[], $3::int[], $4::int[], $5::int[], $6::int[]) AS v(wallet, cls, observed, wins, losses, early)
      WHERE t.address=v.wallet AND (t.classification, t.tokens_observed, t.winners, t.losers, t.early_entries)
        IS DISTINCT FROM (v.cls, v.observed, v.wins, v.losses, v.early) RETURNING t.address`,
      [part.map((r) => r.wallet), cls, part.map((r) => r.observed), part.map((r) => r.wins), part.map((r) => r.losses), part.map((r) => r.early)]);
    changed += res.length;
  }
  return { wallets: rows.length, changed };
}

/** Smart-money context for a token's current holders. */
export async function smartMoneyForToken(mint: string) {
  const rows = await query<any>(`
    SELECT tw.address, tw.classification, tw.cluster_id, tw.funding_source, wp.entry_pct_supply, wp.last_pct_supply, wp.status
    FROM wallet_performance wp JOIN tracked_wallets tw ON tw.address = wp.wallet
    WHERE wp.mint=$1 AND wp.status IN ('holding','reduced')`, [mint]);
  const credible = rows.filter((r) => r.classification === 'VERIFIED_PERFORMER' || r.classification === 'EARLY_ENTRY_SPECIALIST');
  const clusters = new Set(credible.map((r) => r.cluster_id ?? r.funding_source ?? r.address));
  const deltas = credible.map((r) => (r.last_pct_supply ?? 0) - (r.entry_pct_supply ?? 0));
  const accumulating = deltas.length ? deltas.reduce((s, d) => s + d, 0) > 0 : null;
  return {
    verifiedWallets: credible.filter((r) => r.classification === 'VERIFIED_PERFORMER').length,
    earlyWallets: credible.filter((r) => r.classification === 'EARLY_ENTRY_SPECIALIST').length,
    independentClusters: clusters.size,
    accumulating,
    devLinkedWallets: rows.filter((r) => r.classification === 'DEVELOPER_LINKED').length,
    insiderWallets: rows.filter((r) => r.classification === 'POTENTIAL_INSIDER').length,
    wallets: credible.map((r) => ({ address: r.address as string, classification: r.classification as string })),
  };
}
