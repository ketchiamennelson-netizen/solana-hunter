import { query } from '../db/pool.js';
import { solanaRpc } from '../providers/solanaRpc.js';
import { capabilities } from '../config/env.js';
import { safe } from '../lib/http.js';
import type { RcReport } from '../providers/rugcheck.js';
import type { JupToken } from '../providers/jupiter.js';

export interface DeveloperReport {
  address: string | null;
  tokensLaunched: number | null;
  tokensSeenBySystem: number;
  ruggedSeen: number;
  rugHistory: boolean | null;
  fundingSource: string | null;
  fundingSourceStatus: 'verified' | 'unknown' | 'unavailable';
  linkedCreators: number;       // other creators funded by the same wallet
  riskLevel: 'low' | 'medium' | 'high' | 'critical' | 'unknown';
  notes: string[];
}

/** Investigate the creator wallet using RugCheck, Jupiter, our own history and (optionally) on-chain funding analysis. */
export async function investigateDeveloper(mint: string, rug: RcReport | null, jup: JupToken | null): Promise<DeveloperReport> {
  const address = rug?.creator ?? jup?.dev ?? null;
  const notes: string[] = [];
  if (!address) return { address: null, tokensLaunched: null, tokensSeenBySystem: 0, ruggedSeen: 0, rugHistory: null, fundingSource: null, fundingSourceStatus: 'unknown', linkedCreators: 0, riskLevel: 'unknown', notes: ['creator wallet unknown'] };
  await query('UPDATE tokens SET creator=$2 WHERE mint=$1 AND creator IS NULL', [mint, address]);

  const rugHistory = rug ? (rug.risks ?? []).some((r) => r.name.toLowerCase().includes('creator history of rugged')) : null;
  const tokensLaunched = jup?.audit?.devMints ?? rug?.creatorTokens?.length ?? null;

  const seen = (await query<{ n: number; rugged: number }>(`SELECT count(*)::int n,
      count(*) FILTER (WHERE hp.rugged)::int rugged
    FROM tokens t LEFT JOIN historical_performance hp ON hp.mint=t.mint WHERE t.creator=$1`, [address]))[0];

  // Funding source: only with a capable RPC (Helius) — public RPC is too rate-limited to be reliable.
  let fundingSource: string | null = null;
  let fundingSourceStatus: DeveloperReport['fundingSourceStatus'] = capabilities.helius ? 'unknown' : 'unavailable';
  const existing = (await query<any>('SELECT * FROM developer_wallets WHERE address=$1', [address]))[0];
  if (existing?.funding_source) { fundingSource = existing.funding_source; fundingSourceStatus = 'verified'; }
  else if (capabilities.helius) {
    const f = await safe(() => solanaRpc.firstFunder(address), 'first funder');
    if (f) { fundingSource = f.funder; fundingSourceStatus = 'verified'; }
  }
  let linkedCreators = 0;
  if (fundingSource) {
    linkedCreators = (await query<{ n: number }>('SELECT count(*)::int n FROM developer_wallets WHERE funding_source=$1 AND address<>$2', [fundingSource, address]))[0].n;
    if (linkedCreators >= 2) notes.push(`funder ${fundingSource.slice(0, 6)}… also funded ${linkedCreators} other token creators (serial launcher pattern)`);
  }

  // An address with thousands of launches is a shared launch service/bot, not one person's track record.
  const sharedLauncher = tokensLaunched !== null && tokensLaunched > 5_000;
  if (sharedLauncher) notes.push(`creator address is a shared launch service (${tokensLaunched} launches) — the real creator's history is unknown`);
  else if (tokensLaunched !== null && tokensLaunched > 20) notes.push(`creator has launched ${tokensLaunched} tokens (serial launcher)`);
  if (seen.rugged > 0) notes.push(`${seen.rugged} of ${seen.n} tokens by this creator observed by this system died/rugged`);
  if (rugHistory) notes.push('RugCheck: creator has history of rugged tokens');

  let riskLevel: DeveloperReport['riskLevel'] = 'low';
  if (rugHistory || seen.rugged >= 2) riskLevel = 'critical';
  else if ((!sharedLauncher && (tokensLaunched ?? 0) > 20) || linkedCreators >= 2 || seen.rugged === 1) riskLevel = 'high';
  else if (sharedLauncher) riskLevel = 'unknown';
  else if ((tokensLaunched ?? 0) > 5) riskLevel = 'medium';
  else if (rugHistory === null && tokensLaunched === null) riskLevel = 'unknown';

  await query(`INSERT INTO developer_wallets (address, tokens_launched, tokens_seen, rugged_tokens, rug_history_flag, funding_source, funding_checked_at, risk_level, notes, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
    ON CONFLICT (address) DO UPDATE SET tokens_launched=COALESCE(EXCLUDED.tokens_launched, developer_wallets.tokens_launched),
      tokens_seen=EXCLUDED.tokens_seen, rugged_tokens=EXCLUDED.rugged_tokens,
      rug_history_flag=COALESCE(EXCLUDED.rug_history_flag, developer_wallets.rug_history_flag),
      funding_source=COALESCE(developer_wallets.funding_source, EXCLUDED.funding_source),
      funding_checked_at=COALESCE(EXCLUDED.funding_checked_at, developer_wallets.funding_checked_at),
      risk_level=EXCLUDED.risk_level, notes=EXCLUDED.notes, updated_at=now()`,
    [address, tokensLaunched, seen.n, seen.rugged, rugHistory, fundingSource, fundingSource ? new Date() : null, riskLevel, JSON.stringify(notes)]);

  return { address, tokensLaunched, tokensSeenBySystem: seen.n, ruggedSeen: seen.rugged, rugHistory, fundingSource, fundingSourceStatus, linkedCreators, riskLevel, notes };
}
