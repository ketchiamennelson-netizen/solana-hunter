import { Bot, type Context } from 'grammy';
import { env, capabilities } from '../config/env.js';
import { query } from '../db/pool.js';
import { queues } from '../queue/queues.js';
import { analyzeNow } from '../engines/pipeline.js';
import { decideAlerts } from '../engines/monitor.js';
import { performanceSummary } from '../engines/performance.js';
import { getSettings, updateSetting, SETTING_KEYS, DEFAULT_SETTINGS, type Settings } from '../config/settings.js';
import { formatAlert, splitMessage, esc } from './format.js';
import { fmtUsd, fmtPct, isSolanaAddress } from '../lib/util.js';
import { logger } from '../lib/logger.js';

const HELP = `<b>SOLANA 100X HUNTER</b> — research &amp; alerts only. No trades are ever executed.

/start — activate the bot
/scan — run a fresh discovery sweep now
/top — highest-scoring current opportunities
/watchlist — tracked tokens (<code>/watchlist add MINT</code>, <code>/watchlist remove MINT</code>)
/details MINT — full investigation of a token
/wallets — tracked smart-money wallets (<code>/wallets add ADDRESS label</code>)
/performance — historical alert performance (<code>/performance 7d</code>)
/risk — recent security warnings &amp; urgent alerts
/settings — view filters (<code>/settings set minLiquidity 20000</code>)
/help — this message`;

async function reply(ctx: Context, text: string) {
  for (const part of splitMessage(text)) await ctx.reply(part, { parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
}
const arg = (ctx: Context) => (ctx.message?.text ?? '').split(/\s+/).slice(1);

export function createBot() {
  if (!capabilities.telegram) throw new Error('TELEGRAM_BOT_TOKEN and TELEGRAM_ALLOWED_USER_ID must be set to run the bot');
  const bot = new Bot(env.TELEGRAM_BOT_TOKEN!);
  const allowed = String(env.TELEGRAM_ALLOWED_USER_ID);

  // Authorisation: silently ignore everyone except the configured user.
  bot.use(async (ctx, nxt) => {
    if (String(ctx.from?.id) !== allowed) { logger.warn({ from: ctx.from?.id }, 'unauthorised telegram access blocked'); return; }
    await nxt();
  });

  bot.command('start', (ctx) => reply(ctx, `✅ Activated. Alerts will be delivered here.\nYour user id: <code>${ctx.from?.id}</code>\n\n${HELP}`));
  bot.command('help', (ctx) => reply(ctx, HELP));

  bot.command('scan', async (ctx) => {
    await queues.discovery.add('sweep', {}, { priority: 1 });
    await reply(ctx, '🔎 Discovery sweep queued. Qualifying tokens will be alerted automatically; use /top in a few minutes.');
  });

  bot.command('top', async (ctx) => {
    const rows = await query<any>(`SELECT DISTINCT ON (t.mint) t.mint, t.symbol, t.name, s.total, s.verdict, s.security_classification, s.confidence, s.created_at
      FROM opportunity_scores s JOIN tokens t ON t.mint=s.mint
      WHERE s.created_at > now() - interval '24 hours' AND s.security_classification <> 'REJECT'
      ORDER BY t.mint, s.created_at DESC`);
    rows.sort((a, b) => b.total - a.total);
    if (!rows.length) return reply(ctx, 'No scored opportunities in the last 24h yet.');
    const lines = rows.slice(0, 10).map((r, i) => `${i + 1}. <b>${esc(r.symbol ?? '?')}</b> ${r.total}/100 · ${r.security_classification} · ${r.verdict} · conf ${r.confidence}\n<code>${r.mint}</code>`);
    await reply(ctx, `<b>Top opportunities (24h, latest score)</b>\n\n${lines.join('\n\n')}\n\nUse /details MINT for the full report.`);
  });

  bot.command('details', async (ctx) => {
    const mint = arg(ctx)[0];
    if (!mint || !isSolanaAddress(mint)) return reply(ctx, 'Usage: <code>/details MINT_ADDRESS</code>');
    await reply(ctx, `⏳ Investigating <code>${esc(mint)}</code> (market, security, developer, holders, narrative)…`);
    try {
      const r = await analyzeNow(mint);
      await decideAlerts(r).catch(() => []);
      await reply(ctx, formatAlert(r, 'TOKEN INVESTIGATION (on request).'));
    } catch (e) {
      await reply(ctx, `❌ Investigation failed: ${esc((e as Error).message)}`);
    }
  });

  bot.command('watchlist', async (ctx) => {
    const [sub, mint] = arg(ctx);
    if ((sub === 'add' || sub === 'remove') && mint && isSolanaAddress(mint)) {
      if (sub === 'add') {
        await query(`INSERT INTO tokens (mint, discovery_sources) VALUES ($1, ARRAY['manual']) ON CONFLICT DO NOTHING`, [mint]);
        await query(`INSERT INTO watchlists (mint, added_by, reason) VALUES ($1,'user','manual') ON CONFLICT (mint) DO UPDATE SET active=true, added_by='user'`, [mint]);
      } else await query('UPDATE watchlists SET active=false WHERE mint=$1', [mint]);
      return reply(ctx, `✅ Watchlist ${sub === 'add' ? 'added' : 'removed'}: <code>${esc(mint)}</code>`);
    }
    const rows = await query<any>(`SELECT w.*, t.symbol, t.latest_score FROM watchlists w JOIN tokens t ON t.mint=w.mint WHERE w.active ORDER BY w.last_score DESC NULLS LAST LIMIT 25`);
    if (!rows.length) return reply(ctx, 'Watchlist is empty. Add with <code>/watchlist add MINT</code>.');
    await reply(ctx, `<b>Watchlist</b> (monitored every ${env.MONITOR_INTERVAL_SEC / 60} min for dev selling, LP pulls, distribution and risk changes)\n\n` +
      rows.map((r) => `• <b>${esc(r.symbol ?? '?')}</b> score ${r.last_score ?? '—'} · ${r.last_security ?? 'pending'} · liq ${fmtUsd(r.last_liquidity)} · ${r.added_by}\n<code>${r.mint}</code>`).join('\n'));
  });

  bot.command('wallets', async (ctx) => {
    const [sub, addr, ...label] = arg(ctx);
    if (sub === 'add' && addr && isSolanaAddress(addr)) {
      await query(`INSERT INTO tracked_wallets (address, label, source) VALUES ($1,$2,'manual') ON CONFLICT (address) DO UPDATE SET label=EXCLUDED.label, source='manual'`, [addr, label.join(' ') || null]);
      return reply(ctx, `✅ Tracking wallet <code>${esc(addr)}</code> (manual). It will be flagged whenever it appears in a scanned token's top holders.`);
    }
    const counts = await query<any>('SELECT classification, count(*)::int n FROM tracked_wallets GROUP BY classification ORDER BY n DESC');
    const best = await query<any>(`SELECT address, label, classification, tokens_observed, winners, losers, early_entries FROM tracked_wallets
      WHERE classification IN ('VERIFIED_PERFORMER','EARLY_ENTRY_SPECIALIST') OR source='manual' ORDER BY winners DESC, tokens_observed DESC LIMIT 15`);
    await reply(ctx, `<b>Tracked wallets</b>\n${counts.map((c) => `${c.classification}: ${c.n}`).join('\n') || 'none yet'}\n\n` +
      (best.length ? best.map((b) => `• <code>${b.address}</code> ${esc(b.label ?? '')}\n  ${b.classification} · observed ${b.tokens_observed} · wins ${b.winners} · losses ${b.losers} · early ${b.early_entries}`).join('\n')
        : '<i>No wallet has enough verified history for a smart-money classification yet. Classification requires ≥8 completed token outcomes (or ≥5 early entries with ≥2 wins), including losers.</i>'));
  });

  bot.command('performance', async (ctx) => {
    const h = (arg(ctx)[0] ?? '24h') as '1h' | '6h' | '24h' | '7d' | '30d';
    if (!['1h', '6h', '24h', '7d', '30d'].includes(h)) return reply(ctx, 'Usage: /performance [1h|6h|24h|7d|30d]');
    const p = await performanceSummary(h);
    const line = (s: any) => `${esc(s.cohort)}: n=${s.n} · win ${s.winRate === null ? '—' : fmtPct(s.winRate * 100, 0)} · median ${fmtPct(s.medianRet, 0)} · avg ${fmtPct(s.avgRet, 0)} · rug ${s.rugRate === null ? '—' : fmtPct(s.rugRate * 100, 0)} · maxDD med ${fmtPct(s.medianDrawdown, 0)} · exec24h med ${fmtPct(s.medianExec, 0)}`;
    await reply(ctx, `<b>Paper performance @ ${h}</b> (forward-tracked from first scoring; includes rejected tokens & rugs)\n\n${line(p.all)}\n` +
      `False-positive rate (alerted ≤−50% or rugged): ${p.falsePositiveRate === null ? '—' : fmtPct(p.falsePositiveRate * 100, 0)}\n\n<b>By cohort</b>\n${p.byCohort.map(line).join('\n')}\n\n<b>By score</b>\n${p.byScore.map(line).join('\n')}\n\n<b>By narrative</b>\n${p.byNarrative.map(line).join('\n')}`);
  });

  bot.command('risk', async (ctx) => {
    const urgent = await query<any>(`SELECT a.created_at, t.symbol, a.mint, a.kind FROM alerts a JOIN tokens t ON t.mint=a.mint WHERE a.kind IN ('urgent','risk_change') ORDER BY a.created_at DESC LIMIT 10`);
    const warns = await query<any>(`SELECT DISTINCT ON (r.mint) r.mint, t.symbol, r.classification, r.critical_issues, r.warnings, r.created_at
      FROM security_reports r JOIN tokens t ON t.mint=r.mint JOIN watchlists w ON w.mint=r.mint AND w.active
      WHERE r.classification <> 'PASS' ORDER BY r.mint, r.created_at DESC`);
    const lines = warns.slice(0, 10).map((w) => `• <b>${esc(w.symbol ?? '?')}</b> ${w.classification}: ${esc([...w.critical_issues, ...w.warnings].slice(0, 3).join('; '))}`);
    await reply(ctx, `<b>Urgent alerts</b>\n${urgent.map((u) => `• ${u.created_at.toISOString().slice(0, 16)} ${esc(u.symbol ?? '?')} ${u.kind}`).join('\n') || 'none'}\n\n<b>Watched tokens with security concerns</b>\n${lines.join('\n') || 'none'}`);
  });

  bot.command('settings', async (ctx) => {
    const [sub, key, value] = arg(ctx);
    if (sub === 'set' && key && value !== undefined) {
      if (!SETTING_KEYS.includes(key as keyof Settings)) return reply(ctx, `Unknown key. Valid: ${SETTING_KEYS.join(', ')}`);
      try { await updateSetting(key as keyof Settings, value); } catch (e) { return reply(ctx, esc((e as Error).message)); }
    }
    const s = await getSettings();
    await reply(ctx, `<b>Settings</b> (starting thresholds, not truth)\n${SETTING_KEYS.map((k) => `• ${k}: <b>${s[k]}</b>${s[k] !== DEFAULT_SETTINGS[k] ? ` (default ${DEFAULT_SETTINGS[k]})` : ''}`).join('\n')}\n\nChange: <code>/settings set KEY VALUE</code>`);
  });

  bot.catch((err) => logger.error({ err: err.message }, 'bot error'));
  return bot;
}

export async function startBot() {
  const bot = createBot();
  await bot.api.setMyCommands([
    { command: 'start', description: 'Activate the bot' }, { command: 'scan', description: 'Request a fresh scan' },
    { command: 'top', description: 'Highest-scoring opportunities' }, { command: 'watchlist', description: 'Tracked tokens' },
    { command: 'details', description: 'Investigate a mint address' }, { command: 'wallets', description: 'Smart-money wallets' },
    { command: 'performance', description: 'Historical alert performance' }, { command: 'risk', description: 'Security warnings' },
    { command: 'settings', description: 'Adjust filters' }, { command: 'help', description: 'Available commands' },
  ]).catch((e) => logger.warn({ err: e.message }, 'setMyCommands failed'));
  bot.start({ drop_pending_updates: true, onStart: (me) => logger.info({ bot: me.username }, 'telegram bot started') });
  return bot;
}
