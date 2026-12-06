import { query } from '../db/pool.js';
import { xApi } from '../providers/x.js';
import { safe } from '../lib/http.js';

/** Token-level social signal from X (only when configured). Never fabricated: returns null when unavailable. */
export async function tokenSocial(mint: string, symbol: string | null) {
  if (!xApi.available()) return null;
  const recent = (await query<any>(`SELECT * FROM social_signals WHERE mint=$1 AND source='x' AND collected_at > now() - interval '30 minutes'
    ORDER BY collected_at DESC LIMIT 1`, [mint]))[0];
  if (recent) return { mentions: recent.mentions, uniqueAuthors: recent.unique_authors, notableAuthors: recent.notable_authors, botSuspectRatio: Number(recent.bot_suspect_ratio) };
  const q = symbol && /^[A-Za-z0-9]{2,10}$/.test(symbol) ? `(${mint} OR "$${symbol}")` : mint;
  const r = await safe(() => xApi.search(q), 'x token search');
  if (!r) return null;
  await query(`INSERT INTO social_signals (mint, source, query, mentions, unique_authors, engagement, notable_authors, bot_suspect_ratio, raw)
    VALUES ($1,'x',$2,$3,$4,$5,$6,$7,$8)`, [mint, r.query, r.mentions, r.uniqueAuthors, r.engagement, r.notableAuthors, r.botSuspectRatio, JSON.stringify({ sample: r.sample })]);
  return { mentions: r.mentions, uniqueAuthors: r.uniqueAuthors, notableAuthors: r.notableAuthors, botSuspectRatio: r.botSuspectRatio };
}
