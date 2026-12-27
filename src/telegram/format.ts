import type { ScoredResult } from '../engines/pipeline.js';
import { dangerLine } from '../engines/danger.js';
import { LABELS, type ComponentKey } from '../engines/scoring.js';
import { fmtUsd, fmtPct } from '../lib/util.js';

export const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const V = '✅'; // verified marker
const E = '≈';  // estimate marker
const U = '❔'; // unknown marker

function authority(a: string) {
  if (a === 'revoked') return `${V} Revoked`;
  if (a === 'UNKNOWN') return `${U} UNKNOWN (not verified)`;
  return `⛔ ENABLED (${esc(a.slice(0, 8))}…)`;
}

function entryAnalysis(r: ScoredResult): string[] {
  const out: string[] = [];
  const t = r.ageHours;
  out.push(t === null ? '• Token age: UNKNOWN.' : t <= 24 ? `• Still early: ${t.toFixed(1)}h since launch.` : `• ${t.toFixed(0)}h since launch — no longer brand-new.`);
  const slip = r.upside.entrySlippagePct?.[100];
  if (r.ctx.market?.liquidityUsd) out.push(`• Liquidity ${fmtUsd(r.ctx.market.liquidityUsd)} — ${E} entry slippage for $100: ${slip !== undefined ? slip.toFixed(2) + '%' : 'UNKNOWN'}.`);
  const s1 = r.ctx.jup?.stats1h;
  if (s1 && r.snapshot?.organic_volume_ratio_1h !== null && r.snapshot?.organic_volume_ratio_1h !== undefined) {
    const ratio = Number(r.snapshot.organic_volume_ratio_1h) * 100;
    out.push(`• Buying pressure: ${s1.numOrganicBuyers ?? '?'} organic buyers in 1h; ${ratio.toFixed(1)}% of 1h volume classed organic by Jupiter${ratio < 10 ? ' — mostly bot flow' : ''}.`);
  } else out.push('• Organic share of buying pressure: UNKNOWN.');
  const pc = r.ctx.market?.priceChange24h;
  if (pc !== null && pc !== undefined) out.push(pc > 500 ? `• Price already +${pc.toFixed(0)}% in 24h — significant expansion already happened; chasing risk is high.` : `• Price change 24h: ${pc.toFixed(0)}% — not over-extended by this measure.`);
  if (r.paidPromotion) out.push('• Paid DexScreener boost is active — some attention is purchased.');
  return out;
}

/** Full alert in the mandated SOLANA 100X HUNTER format (Telegram HTML). */
export function formatAlert(r: ScoredResult, header = 'NEW TOKEN DISCOVERED.'): string {
  const t = r.token ?? {};
  const m = r.ctx.market;
  const j = r.ctx.jup;
  const sec = r.security;
  const sm = r.smartMoney;
  const n = r.narrative;
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const launch = j?.firstPool?.createdAt ?? j?.createdAt ?? (m?.pairCreatedAt ? new Date(m.pairCreatedAt).toISOString() : null);
  const L: string[] = [];
  L.push('<b>SOLANA 100X HUNTER</b>', '', `<b>${esc(header)}</b>`, `<i>Alert time: ${now}</i>`, `<i>Legend: ${V} verified · ${E} estimate · ${U} unknown</i>`, '');
  L.push(`<b>TOKEN NAME:</b> ${esc(t.name ?? j?.name ?? 'UNKNOWN')}`);
  L.push(`<b>TICKER:</b> ${esc(t.symbol ?? j?.symbol ?? 'UNKNOWN')}`);
  L.push(`<b>MINT ADDRESS:</b> <code>${esc(r.mint)}</code>`);
  L.push(`<b>LAUNCH TIME:</b> ${launch ? `${V} ${esc(launch.replace('T', ' ').slice(0, 16))} UTC (${r.ageHours?.toFixed(1)}h ago)` : `${U} UNKNOWN`}`, '');
  L.push(`<b>CURRENT MARKET CAP:</b> ${V} ${fmtUsd(m?.marketCap ?? j?.mcap)}`);
  L.push(`<b>CURRENT PRICE:</b> ${V} ${fmtUsd(m?.priceUsd ?? j?.usdPrice)}`);
  L.push(`<b>LIQUIDITY:</b> ${V} ${fmtUsd(m?.liquidityUsd ?? j?.liquidity)}`);
  L.push(`<b>1H VOLUME:</b> ${V} ${fmtUsd(m?.volume.h1)}`);
  L.push(`<b>24H VOLUME:</b> ${V} ${fmtUsd(m?.volume.h24)}`);
  const holders = j?.holderCount ?? r.ctx.rug?.totalHolders ?? null;
  L.push(`<b>HOLDER COUNT:</b> ${holders ? `${V} ${holders}` : `${U} UNKNOWN`}`, '');
  L.push(`<b>TOP 10 HOLDER CONCENTRATION:</b> ${sec.checks.holders === 'unknown' ? `${U} UNKNOWN` : `${V} ${fmtPct(sec.top10Pct)} (excl. liquidity pools)`}`);
  L.push(`<b>DEVELOPER HOLDINGS:</b> ${sec.devPct === null ? `${U} UNKNOWN` : `${V} ${fmtPct(sec.devPct, 2)}`}`);
  L.push(`<b>MINT AUTHORITY:</b> ${authority(sec.mintAuthority)}`);
  L.push(`<b>FREEZE AUTHORITY:</b> ${authority(sec.freezeAuthority)}`);
  L.push(`<b>LIQUIDITY STATUS:</b> ${sec.lpLockedPct === null ? (r.ctx.market?.bondingCurve ? `${V} on launchpad bonding curve (no LP yet)` : `${U} LP lock/burn unverifiable`) : `${V} ${sec.lpLockedPct.toFixed(0)}% LP locked/burned`}`);
  const st = sec.sellTest;
  L.push(`<b>SELL TEST (Jupiter quotes, nothing traded):</b> ${!st || st.status === 'unknown' ? `${U} could not run` : st.status === 'not_tradable' ? `${U} no Jupiter route yet` : st.status === 'no_sell_route' ? '⛔ buy route exists but NO sell route' : `${V} ${st.testSol} SOL in and straight back out loses ${st.roundTripLossPct?.toFixed(1)}%${st.venue ? ` (${esc(st.venue)})` : ''} — a sell route exists; this does not rule out every trap`}`);
  L.push(`<b>LINKED WALLET GROUPS (bundles):</b> ${sec.insiderNetworks === null ? `${U} UNKNOWN` : sec.insiderNetworks === 0 ? `${V} none detected by RugCheck` : `${V} ${sec.insiderNetworks} group(s) holding ~${fmtPct(sec.bundleClusterPct ?? null)}`}`);
  L.push(`<b>EARLY SNIPER CHECK:</b> ${U} NOT CHECKED (needs paid/keyed blockchain data)`);
  const dv = r.ctx.developer;
  L.push(`<b>CREATOR HISTORY:</b> ${!dv || dv.riskLevel === 'unknown' ? `${U} UNKNOWN` : `${dv.riskLevel.toUpperCase()} risk${dv.tokensLaunched !== null ? ` · ${dv.tokensLaunched} tokens launched` : ''}${dv.notes.length ? ` · ${esc(dv.notes.join('; '))}` : ''}`}`, '');
  L.push(`<b>NARRATIVE:</b> ${n ? `${esc(n.name)}${n.catalyst ? ` — catalyst: ${esc(n.catalyst)} ${n.catalystVerified ? '(corroborated)' : '(UNVERIFIED hypothesis)'}` : ''}` : `${U} No narrative cluster identified`}`);
  L.push(`<b>NARRATIVE STAGE:</b> ${n ? `${n.stage.replace(/_/g, ' ')} (${n.tokenCount} tokens; this is #${n.tokenRank ?? '?'} by launch)` : `${U} UNKNOWN`}`);
  L.push(`<b>SOCIAL ATTENTION:</b> ${r.social ? `${V} X: ${r.social.mentions} recent posts, ${r.social.uniqueAuthors} unique authors, ${r.social.notableAuthors} notable, ${(r.social.botSuspectRatio * 100).toFixed(0)}% bot-suspect` : `${U} UNAVAILABLE (no X API data) — on-chain proxy: Jupiter organic score ${j?.organicScore !== undefined ? j.organicScore.toFixed(0) : 'UNKNOWN'}`}`);
  L.push(`<b>SMART-MONEY ACTIVITY:</b> ${sm.verifiedWallets + sm.earlyWallets > 0 ? `${V} ${sm.verifiedWallets} verified performers, ${sm.earlyWallets} early specialists (${sm.independentClusters} independent clusters)${sm.accumulating === true ? ', accumulating' : sm.accumulating === false ? ', reducing' : ''}` : 'None verified among top holders (tracking history still building)'}${sm.devLinkedWallets ? ` · ⚠️ ${sm.devLinkedWallets} dev-linked` : ''}`, '');
  L.push(`<b>SECURITY GATE:</b> ${sec.classification === 'PASS' ? '🟢 PASS — no red flags found by these checks (not a guarantee)' : sec.classification === 'WARNING' ? '🟡 WARNING — see risks below' : '🔴 REJECT — no buy recommendation'}`);
  L.push(`<b>OPPORTUNITY SCORE:</b> ${r.score.total}/100 — ${esc(r.score.classification)}`);
  L.push(`<b>RESEARCH CONFIDENCE:</b> ${r.score.confidence}${r.score.confidenceReasons.length ? ` (${esc(r.score.confidenceReasons.join('; '))})` : ''}`, '');

  L.push(esc(dangerLine(r.score.danger)), '');
  if (r.score.antiFomo) L.push(`<b>ANTI-FOMO:</b> ⏳ ${esc(r.score.antiFomo)} — not an early entry`, '');
  L.push('<b>SCORE BREAKDOWN:</b>');
  const comps = r.score.components;
  for (const [k, c] of Object.entries(comps)) {
    const pos = c.reasons.filter((x) => x.startsWith('+'));
    const zero = c.reasons.find((x) => x.startsWith('0 '));
    const why = pos.length ? pos.map((x) => x.replace(/^\+[\d.]+ /, '')).join('; ') : zero ? zero.slice(2) : '';
    L.push(`• <b>${LABELS[k as ComponentKey] ?? k}</b> ${c.score}/${c.max}${why ? `: ${esc(why)}` : ''}`);
  }
  L.push('');
  L.push(`<b>POTENTIAL UPSIDE</b> <i>(${E} theoretical market-cap multiples vs executable value of $50 after fees, slippage & exit impact)</i>:`);
  if (r.upside.available) {
    for (const s of r.upside.scenarios) {
      const p50 = s.positions.find((p) => p.invest === 50)!;
      L.push(`${s.multiple}X: mcap ${fmtUsd(s.targetMarketCap)} · needs ~${fmtUsd(s.requiredNetInflowUsd)} net inflow · $50 → ${fmtUsd(p50.executableValue)} executable (theoretical ${fmtUsd(p50.theoreticalValue)})`);
    }
    const o = r.upside.targetOdds;
    if (o?.sufficient) {
      L.push(`<b>How often similar coins hit targets within 7 days</b> <i>(${o.n} logged coins with a similar score; a floor, not exact)</i>:`);
      L.push(o.rows.map((x) => `${x.multiple}x: ${x.hitPct}%`).join(' · ') + (o.ruggedPct !== null ? ` · died/rugged: ${o.ruggedPct}%` : ''));
    } else L.push(`<b>Chance of hitting 2x/5x/10x:</b> INSUFFICIENT DATA (${o?.n ?? 0} of ${o?.needed ?? 30} logged similar coins needed)`);
    for (const note of r.upside.notes) L.push(`<i>• ${esc(note)}</i>`);
  } else L.push(`${U} Not computable: ${esc(r.upside.reason)}`);
  L.push('');
  L.push('<b>RISKS:</b>');
  for (const x of sec.critical) L.push(`⛔ ${esc(x)}`);
  for (const x of sec.warnings) L.push(`⚠️ ${esc(x)}`);
  for (const x of sec.unknowns) L.push(`❔ ${esc(x)}`);
  for (const x of r.ctx.developer?.notes ?? []) L.push(`👤 ${esc(x)}`);
  if (r.ctx.developer?.fundingSourceStatus === 'unavailable') L.push('❔ Developer funding source not analysed (needs HELIUS_API_KEY)');
  if (r.filterMisses.length) L.push(`📏 Outside configured filters: ${esc(r.filterMisses.join(', '))}`);
  L.push('• Memecoins are extremely volatile; most go to zero. Nothing here is rug-proof or a guarantee.', '');
  L.push('<b>ENTRY ANALYSIS:</b>', ...entryAnalysis(r).map(esc), '');
  L.push(`<b>FINAL VERDICT:</b> ${r.score.verdict}`, '');
  L.push('<b>RESEARCH LINKS:</b>');
  L.push(`• <a href="https://dexscreener.com/solana/${r.mint}">DexScreener</a> · <a href="https://solscan.io/token/${r.mint}">Solscan</a> · <a href="https://rugcheck.xyz/tokens/${r.mint}">RugCheck</a> · <a href="https://jup.ag/tokens/${r.mint}">Jupiter</a>`);
  if (t.twitter_url) L.push(`• <a href="${esc(t.twitter_url)}">X / Twitter</a> (project-supplied link, unverified)`);
  if (t.website_url) L.push(`• <a href="${esc(t.website_url)}">Website</a> (project-supplied link, unverified)`);
  if (r.ctx.developer?.address) L.push(`• Creator: <a href="https://solscan.io/account/${r.ctx.developer.address}">${esc(r.ctx.developer.address.slice(0, 8))}…</a>`);
  L.push('', '<i>Research only. No trade has been or will be executed. You decide.</i>');
  return L.join('\n');
}

/** Telegram limits messages to 4096 chars: split on line boundaries. */
export function splitMessage(text: string, limit = 3900): string[] {
  if (text.length <= limit) return [text];
  const parts: string[] = []; let cur = '';
  for (const line of text.split('\n')) {
    if ((cur + '\n' + line).length > limit) { parts.push(cur); cur = line; } else cur = cur ? `${cur}\n${line}` : line;
  }
  if (cur) parts.push(cur);
  return parts;
}
