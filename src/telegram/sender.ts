import { env, capabilities } from '../config/env.js';
import { query } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { splitMessage } from './format.js';

/** Send to the authorised chat via the Bot API. Without credentials, logs the alert (dry-run) and records it unsent. */
export async function sendTelegram(text: string): Promise<{ ok: boolean; error?: string }> {
  const chat = env.TELEGRAM_ALERT_CHAT_ID ?? env.TELEGRAM_ALLOWED_USER_ID;
  if (!capabilities.telegram || !chat) {
    logger.info({ preview: text.slice(0, 300) }, 'telegram not configured — alert recorded only (dry-run)');
    return { ok: false, error: 'telegram not configured' };
  }
  for (const part of splitMessage(text)) {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: part, parse_mode: 'HTML', disable_web_page_preview: true }),
    });
    if (!res.ok) {
      const body = await res.text();
      if (res.status === 429) throw new Error('telegram rate limited'); // let BullMQ retry with backoff
      return { ok: false, error: `HTTP ${res.status}: ${body.slice(0, 200)}` };
    }
  }
  return { ok: true };
}

/** Insert an alert row exactly once per dedupe key. Returns the id if new, null if a duplicate. */
export async function createAlert(mint: string, kind: string, dedupeKey: string, message: string, score?: number, verdict?: string) {
  const r = await query<{ id: number }>(`INSERT INTO alerts (mint, kind, dedupe_key, score, verdict, message) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`, [mint, kind, dedupeKey, score ?? null, verdict ?? null, message]);
  return r[0]?.id ?? null;
}

export async function deliverAlert(id: number) {
  const a = (await query<any>('SELECT * FROM alerts WHERE id=$1', [id]))[0];
  if (!a || a.sent) return;
  const r = await sendTelegram(a.message);
  await query('UPDATE alerts SET sent=$2, sent_at=CASE WHEN $2 THEN now() END, error=$3 WHERE id=$1', [id, r.ok, r.error ?? null]);
}
