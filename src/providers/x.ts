import { registerProvider, requestJson } from '../lib/http.js';
import { env, capabilities } from '../config/env.js';

// X API v2 recent search (Basic tier: low request caps — keep usage modest).
registerProvider('x_api', { rps: 0.2, burst: 1 });

export interface XSearchSummary {
  query: string;
  mentions: number;
  uniqueAuthors: number;
  engagement: number;                 // likes + reposts + replies + quotes
  notableAuthors: number;             // authors with >= 10k followers or verified
  botSuspectRatio: number;            // share of posts from new/low-follower accounts with near-identical text
  oldestAt: string | null;
  newestAt: string | null;
  nonCryptoShare: number;             // share of posts not mentioning crypto vocabulary
  sample: { text: string; author: string; followers: number; likes: number }[];
}

const CRYPTO_WORDS = /\b(sol|solana|pump|ca|contract|token|coin|memecoin|\$[a-z]+|dex|moon|100x|ape|jup|raydium)\b/i;

export const xApi = {
  available: () => capabilities.x,
  async search(query: string): Promise<XSearchSummary | null> {
    if (!capabilities.x) return null;
    const params = new URLSearchParams({
      query: `${query} -is:retweet`,
      max_results: '100',
      'tweet.fields': 'public_metrics,author_id,created_at',
      expansions: 'author_id',
      'user.fields': 'public_metrics,verified,created_at',
    });
    const r = await requestJson<any>('x_api', `https://api.x.com/2/tweets/search/recent?${params}`, {
      headers: { authorization: `Bearer ${env.X_BEARER_TOKEN}` }, retries: 1,
    });
    const tweets: any[] = r?.data ?? [];
    const users = new Map<string, any>((r?.includes?.users ?? []).map((u: any) => [u.id, u]));
    const authors = new Set(tweets.map((t) => t.author_id));
    let engagement = 0; let notable = 0; let suspect = 0; let nonCrypto = 0;
    const textCounts = new Map<string, number>();
    for (const t of tweets) {
      const m = t.public_metrics ?? {};
      engagement += (m.like_count ?? 0) + (m.retweet_count ?? 0) + (m.reply_count ?? 0) + (m.quote_count ?? 0);
      const norm = String(t.text).toLowerCase().replace(/https?:\S+|@\w+|\d+/g, '').trim().slice(0, 80);
      textCounts.set(norm, (textCounts.get(norm) ?? 0) + 1);
      if (!CRYPTO_WORDS.test(t.text)) nonCrypto++;
    }
    for (const id of authors) {
      const u = users.get(id); const f = u?.public_metrics?.followers_count ?? 0;
      if (u?.verified || f >= 10_000) notable++;
    }
    for (const t of tweets) {
      const u = users.get(t.author_id); const f = u?.public_metrics?.followers_count ?? 0;
      const ageDays = u?.created_at ? (Date.now() - Date.parse(u.created_at)) / 86_400_000 : 999;
      const norm = String(t.text).toLowerCase().replace(/https?:\S+|@\w+|\d+/g, '').trim().slice(0, 80);
      if ((f < 50 && ageDays < 60) || (textCounts.get(norm) ?? 0) >= 3) suspect++;
    }
    const times = tweets.map((t) => t.created_at).filter(Boolean).sort();
    return {
      query, mentions: tweets.length, uniqueAuthors: authors.size, engagement, notableAuthors: notable,
      botSuspectRatio: tweets.length ? suspect / tweets.length : 0,
      oldestAt: times[0] ?? null, newestAt: times[times.length - 1] ?? null,
      nonCryptoShare: tweets.length ? nonCrypto / tweets.length : 0,
      sample: tweets.slice(0, 5).map((t) => {
        const u = users.get(t.author_id);
        return { text: String(t.text).slice(0, 200), author: u?.username ?? t.author_id, followers: u?.public_metrics?.followers_count ?? 0, likes: t.public_metrics?.like_count ?? 0 };
      }),
    };
  },
};
