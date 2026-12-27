import { z } from 'zod';
import { query } from '../db/pool.js';
import { jupiter } from '../providers/jupiter.js';
import { xApi } from '../providers/x.js';
import { llmStructured } from '../providers/llm.js';
import { safe } from '../lib/http.js';
import { mapLimit } from '../lib/util.js';
import { logger } from '../lib/logger.js';
import type { NarrativeStage } from './scoring.js';

export interface StageInput {
  ageHours: number;
  tokenCount: number;
  tokenCountPrev: number;
  volume24h: number;
  volume24hPrev: number | null;
  leaderShare: number | null;
  mentions: number | null;
  mentionsPrev: number | null;
  notableAuthors: number | null;
  outsideCrypto: boolean | null;
}

/** Pure lifecycle classifier for a narrative. */
export function classifyStage(s: StageInput): NarrativeStage {
  const volDecline = s.volume24hPrev !== null && s.volume24hPrev > 0 && s.volume24h < s.volume24hPrev * 0.6;
  const mentionDecline = s.mentions !== null && s.mentionsPrev !== null && s.mentionsPrev > 0 && s.mentions < s.mentionsPrev * 0.6;
  if (s.ageHours > 12 && volDecline && (mentionDecline || s.mentions === null)) return 'LOSING_MOMENTUM';
  if (s.tokenCount >= 15 || (s.tokenCount >= 8 && (s.leaderShare ?? 0) >= 0.7)) return 'OVERCROWDED';
  if ((s.outsideCrypto && (s.notableAuthors ?? 0) >= 5) || s.tokenCount >= 8) return 'MAINSTREAM_ATTENTION';
  const growing = s.tokenCount > s.tokenCountPrev || (s.mentions !== null && s.mentionsPrev !== null && s.mentions > s.mentionsPrev * 1.5);
  if (s.tokenCount >= 4 || (s.ageHours >= 24 && growing)) return 'GAINING_MOMENTUM';
  if (s.ageHours < 6 && s.tokenCount <= 2) return 'BRAND_NEW';
  return 'EARLY_EMERGING';
}

const STOP = new Set(('the a an of to and or in on for is it this that with by at from be as are was coin token sol solana pump fun meme memecoin official ' +
  'first community inu the new on my your mint desk club world king baby super real based coin token money cash our just will can buy get go we you i me he she they it its not no yes 2 x').split(' '));

export function keywordsFor(text: string): string[] {
  return Array.from(new Set(text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/)
    .filter((w) => w.length >= 3 && w.length <= 20 && !STOP.has(w) && !/^\d+$/.test(w))));
}

interface TokenRow { mint: string; name: string | null; symbol: string | null; description: string | null; launched_at: Date | null; volume_24h: number | null }

const LlmSchema = z.object({
  narratives: z.array(z.object({
    slug: z.string().describe('kebab-case identifier'),
    name: z.string(),
    description: z.string(),
    keywords: z.array(z.string()),
    member_mints: z.array(z.string()),
    catalyst_hypothesis: z.string().describe('what real-world event might drive this; say "unknown" if none is evident from the data'),
    outside_crypto: z.boolean().describe('does the theme come from culture/news outside crypto?'),
  })),
});

async function clusterWithLlm(tokens: TokenRow[]) {
  const lines = tokens.slice(0, 300).map((t) => `${t.mint} | ${t.symbol ?? ''} | ${t.name ?? ''} | ${(t.description ?? '').slice(0, 140).replace(/\s+/g, ' ')}`);
  return llmStructured({
    system: 'You are a memecoin narrative analyst. Group Solana tokens into shared narratives/themes using ONLY the token data provided. ' +
      'Never invent social metrics, posts or events. A narrative needs at least 2 member tokens. Ignore generic tokens with no theme. ' +
      'Catalyst hypotheses must be clearly speculative; write "unknown" if nothing in the data supports one.',
    prompt: `Recently launched Solana tokens (mint | symbol | name | description):\n${lines.join('\n')}\n\nReturn the narratives.`,
    schema: LlmSchema,
    effort: 'low',
  });
}

function clusterByKeywords(tokens: TokenRow[]) {
  const byKw = new Map<string, Set<string>>();
  for (const t of tokens) {
    for (const kw of keywordsFor(`${t.name ?? ''} ${t.symbol ?? ''} ${(t.description ?? '').slice(0, 200)}`)) {
      if (!byKw.has(kw)) byKw.set(kw, new Set());
      byKw.get(kw)!.add(t.mint);
    }
  }
  return [...byKw.entries()].filter(([, m]) => m.size >= 2)
    .sort((a, b) => b[1].size - a[1].size).slice(0, 40)
    .map(([kw, mints]) => ({
      slug: `kw-${kw}`, name: kw.toUpperCase(), description: `Tokens sharing the theme "${kw}" (keyword clustering)`,
      keywords: [kw], member_mints: [...mints], catalyst_hypothesis: 'unknown', outside_crypto: null as boolean | null,
    }));
}

/** One research cycle: cluster recent tokens into narratives, measure growth/competition/social, classify stage. */
export async function runNarrativeCycle() {
  // Feed recent trending names too, so narratives reflect where attention is going, not only what we analysed.
  const trending = (await safe(() => jupiter.top('toptrending', '1h', 100), 'jup trending')) ?? [];
  await mapLimit(trending, 8, async (t) => {
    await query(`INSERT INTO tokens (mint, name, symbol, launched_at, discovery_sources) VALUES ($1,$2,$3,$4,ARRAY['jupiter_trending'])
      ON CONFLICT (mint) DO NOTHING`, [t.id, t.name, t.symbol, t.firstPool?.createdAt ?? t.createdAt ?? null]);
  });
  const tokens = await query<TokenRow>(`
    SELECT t.mint, t.name, t.symbol, t.description, t.launched_at,
      (SELECT volume_24h FROM token_snapshots s WHERE s.mint=t.mint ORDER BY taken_at DESC LIMIT 1) AS volume_24h
    FROM tokens t WHERE t.chain='solana' AND t.discovered_at > now() - interval '72 hours' AND t.name IS NOT NULL`);
  if (tokens.length < 4) { logger.info('narrative: not enough tokens yet'); return { narratives: 0, method: 'none' }; }

  const llm = await clusterWithLlm(tokens);
  const clusters = llm?.narratives?.length ? llm.narratives.map((n) => ({ ...n, outside_crypto: n.outside_crypto as boolean | null })) : clusterByKeywords(tokens);
  const method = llm ? 'llm' : 'keyword';
  const byMint = new Map(tokens.map((t) => [t.mint, t]));

  for (const n of clusters) {
    const members = n.member_mints.filter((m) => byMint.has(m));
    if (members.length < 2) continue;
    const memberRows = members.map((m) => byMint.get(m)!);
    const firstLaunch = Math.min(...memberRows.map((r) => (r.launched_at ? new Date(r.launched_at).getTime() : Date.now())));
    const vols = memberRows.map((r) => ({ mint: r.mint, v: r.volume_24h ?? 0 })).sort((a, b) => b.v - a.v);
    const known = memberRows.filter((r) => r.volume_24h !== null).length;
    const totalVol = known ? vols.reduce((s, x) => s + x.v, 0) : null; // null = unknown, never a fake $0
    const leaderShare = totalVol ? vols[0].v / totalVol : null;

    const existing = (await query<any>('SELECT * FROM narratives WHERE slug=$1', [n.slug]))[0];
    let social: Awaited<ReturnType<typeof xApi.search>> = null;
    if (xApi.available()) social = await safe(() => xApi.search(n.keywords.slice(0, 3).map((k) => `"${k}"`).join(' OR ')), 'x narrative');

    const ageHours = (Date.now() - Math.min(firstLaunch, existing ? new Date(existing.first_seen_at).getTime() : Date.now())) / 3_600_000;
    const stage = classifyStage({
      ageHours, tokenCount: members.length, tokenCountPrev: existing?.token_count ?? 0,
      volume24h: totalVol ?? 0, volume24hPrev: totalVol === null ? null : existing?.total_volume_24h ?? null, leaderShare,
      mentions: social?.mentions ?? null, mentionsPrev: existing?.social_mentions ?? null,
      notableAuthors: social?.notableAuthors ?? null, outsideCrypto: n.outside_crypto ?? (social ? social.nonCryptoShare > 0.4 : null),
    });
    // A catalyst is only "verified" when independent, non-bot social data corroborates it.
    const catalyst = n.catalyst_hypothesis && n.catalyst_hypothesis.toLowerCase() !== 'unknown' ? n.catalyst_hypothesis : null;
    const catalystVerified = !!(catalyst && social && social.notableAuthors >= 3 && social.uniqueAuthors >= 20 && social.botSuspectRatio < 0.4);
    const freshness = Math.max(0, 100 - ageHours * 2);

    const row = (await query<{ id: number }>(`
      INSERT INTO narratives (slug, name, description, keywords, first_seen_at, stage, token_count, token_count_prev, total_volume_24h,
        leader_mint, leader_share, catalyst, catalyst_verified, outside_crypto, social_mentions, social_mentions_prev,
        social_unique_authors, social_engagement, social_source, freshness_score, evidence, updated_at)
      VALUES ($1,$2,$3,$4,to_timestamp($5/1000.0),$6,$7,0,$8,$9,$10,$11,$12,$13,$14,NULL,$15,$16,$17,$18,$19,now())
      ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name, description=EXCLUDED.description, keywords=EXCLUDED.keywords,
        stage=EXCLUDED.stage, token_count_prev=narratives.token_count, token_count=EXCLUDED.token_count,
        total_volume_24h=EXCLUDED.total_volume_24h, leader_mint=EXCLUDED.leader_mint, leader_share=EXCLUDED.leader_share,
        catalyst=EXCLUDED.catalyst, catalyst_verified=EXCLUDED.catalyst_verified, outside_crypto=EXCLUDED.outside_crypto,
        social_mentions_prev=narratives.social_mentions, social_mentions=EXCLUDED.social_mentions,
        social_unique_authors=EXCLUDED.social_unique_authors, social_engagement=EXCLUDED.social_engagement,
        social_source=EXCLUDED.social_source, freshness_score=EXCLUDED.freshness_score, evidence=EXCLUDED.evidence, updated_at=now()
      RETURNING id`,
      [n.slug, n.name, n.description, n.keywords, firstLaunch, stage, members.length, totalVol, vols[0]?.mint ?? null, leaderShare,
        catalyst, catalystVerified, n.outside_crypto, social?.mentions ?? null, social?.uniqueAuthors ?? null, social?.engagement ?? null,
        social ? 'x' : 'none', freshness, JSON.stringify({ method, social_sample: social?.sample ?? [], bot_suspect_ratio: social?.botSuspectRatio ?? null, notable_authors: social?.notableAuthors ?? null })]))[0];
    for (const m of members) {
      await query('INSERT INTO narrative_tokens (narrative_id, mint) VALUES ($1,$2) ON CONFLICT DO NOTHING', [row.id, m]);
      await query('UPDATE tokens SET narrative_id=$1 WHERE mint=$2', [row.id, m]);
    }
    if (social) await query(`INSERT INTO social_signals (narrative_id, source, query, mentions, unique_authors, engagement, notable_authors, bot_suspect_ratio)
      VALUES ($1,'x',$2,$3,$4,$5,$6,$7)`, [row.id, social.query, social.mentions, social.uniqueAuthors, social.engagement, social.notableAuthors, social.botSuspectRatio]);
  }
  logger.info({ clusters: clusters.length, method }, 'narrative cycle complete');
  return { narratives: clusters.length, method };
}

/** Narrative context for a token (used by scoring). */
export async function narrativeForToken(mint: string) {
  const n = (await query<any>(`SELECT n.* FROM narratives n JOIN narrative_tokens nt ON nt.narrative_id=n.id WHERE nt.mint=$1
    ORDER BY n.updated_at DESC LIMIT 1`, [mint]))[0];
  if (!n) return null;
  const ranks = await query<{ mint: string }>(`SELECT t.mint FROM narrative_tokens nt JOIN tokens t ON t.mint=nt.mint
    WHERE nt.narrative_id=$1 ORDER BY t.launched_at ASC NULLS LAST`, [n.id]);
  const idx = ranks.findIndex((r) => r.mint === mint);
  const growth = n.social_mentions !== null && n.social_mentions_prev ? ((n.social_mentions - n.social_mentions_prev) / n.social_mentions_prev) * 100 : null;
  return {
    id: n.id as number, slug: n.slug as string, name: n.name as string, stage: n.stage as NarrativeStage,
    catalyst: n.catalyst as string | null, catalystVerified: !!n.catalyst_verified, hasCatalyst: !!n.catalyst,
    tokenRank: idx >= 0 ? idx + 1 : null, tokenCount: n.token_count as number, socialGrowthPct: growth,
    leaderShare: n.leader_share as number | null, socialSource: n.social_source as string,
    socialMentions: n.social_mentions as number | null,
  };
}
