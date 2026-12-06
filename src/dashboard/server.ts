import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { env, capabilities } from '../config/env.js';
import { query } from '../db/pool.js';
import { queues, QUEUE_NAMES } from '../queue/queues.js';
import { performanceSummary } from '../engines/performance.js';
import { logger } from '../lib/logger.js';

function authorised(req: http.IncomingMessage): boolean {
  if (!env.DASHBOARD_TOKEN) return false;
  const url = new URL(req.url ?? '/', 'http://x');
  const supplied = url.searchParams.get('token') ?? (req.headers.authorization ?? '').replace(/^Bearer /, '');
  const a = Buffer.from(supplied), b = Buffer.from(env.DASHBOARD_TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function stats() {
  const [counts] = await query<any>(`SELECT
      (SELECT count(*)::int FROM tokens) AS scanned,
      (SELECT count(*)::int FROM tokens WHERE status='rejected') AS rejected,
      (SELECT count(*)::int FROM tokens WHERE status='filtered') AS filtered,
      (SELECT count(*)::int FROM tokens WHERE latest_security='WARNING') AS warnings,
      (SELECT count(*)::int FROM tokens WHERE status='qualified') AS qualified,
      (SELECT count(*)::int FROM alerts WHERE kind='opportunity') AS alerts,
      (SELECT count(*)::int FROM alerts WHERE kind<>'opportunity') AS urgent,
      (SELECT count(*)::int FROM tracked_wallets) AS wallets,
      (SELECT count(*)::int FROM tracked_wallets WHERE classification IN ('VERIFIED_PERFORMER','EARLY_ENTRY_SPECIALIST')) AS smart_wallets`);
  const top = await query<any>(`SELECT mint, symbol, name, latest_score, latest_security, status, last_analysed_at FROM tokens
    WHERE latest_score IS NOT NULL AND latest_security <> 'REJECT' AND last_analysed_at > now() - interval '24 hours' ORDER BY latest_score DESC LIMIT 15`);
  const narratives = await query<any>(`SELECT name, stage, token_count, total_volume_24h, catalyst, catalyst_verified, social_source FROM narratives
    WHERE updated_at > now() - interval '24 hours' ORDER BY CASE stage WHEN 'BRAND_NEW' THEN 0 WHEN 'EARLY_EMERGING' THEN 1 WHEN 'GAINING_MOMENTUM' THEN 2 ELSE 3 END, total_volume_24h DESC NULLS LAST LIMIT 15`);
  const providers = await query<any>('SELECT * FROM provider_health ORDER BY provider');
  const workers = await query<any>('SELECT * FROM worker_heartbeats ORDER BY worker');
  const queueCounts = Object.fromEntries(await Promise.all(QUEUE_NAMES.map(async (q) => [q, await queues[q].getJobCounts('waiting', 'active', 'delayed', 'failed')])));
  const perf = await performanceSummary('24h');
  return { counts, top, narratives, providers, workers, queueCounts, perf, capabilities, generatedAt: new Date().toISOString() };
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>SOLANA 100X HUNTER — Monitor</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{--bg:#0d1117;--card:#161b22;--line:#30363d;--fg:#e6edf3;--mut:#8b949e;--ok:#3fb950;--warn:#d29922;--bad:#f85149;--acc:#a371f7}
*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--fg)}
header{padding:16px 24px;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;align-items:center}
h1{font-size:18px;margin:0;letter-spacing:.5px}h2{font-size:13px;text-transform:uppercase;letter-spacing:.6px;color:var(--mut);margin:0 0 10px}
main{padding:20px 24px;display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(380px,1fr))}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:14px 16px;overflow:auto}
.kpis{grid-column:1/-1;display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px}.kpi b{display:block;font-size:24px;font-variant-numeric:tabular-nums}.kpi span{color:var(--mut);font-size:12px}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}td,th{padding:5px 6px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap}th{color:var(--mut);font-weight:500;font-size:12px}
.PASS,.healthy{color:var(--ok)}.WARNING,.degraded{color:var(--warn)}.REJECT,.down{color:var(--bad)}.mono{font-family:ui-monospace,monospace;font-size:12px}
.mut{color:var(--mut)}a{color:var(--acc)}
</style></head><body>
<header><h1>SOLANA 100X HUNTER <span class="mut">· internal monitor</span></h1><span id="ts" class="mut"></span></header>
<main>
<section class="kpis" id="kpis"></section>
<section class="card"><h2>Top-rated tokens (24h)</h2><table id="top"></table></section>
<section class="card"><h2>Active narratives</h2><table id="nar"></table></section>
<section class="card"><h2>Alert performance @24h (paper)</h2><table id="perf"></table></section>
<section class="card"><h2>Provider health</h2><table id="prov"></table></section>
<section class="card"><h2>Workers &amp; queues</h2><table id="work"></table></section>
<section class="card"><h2>Capabilities</h2><table id="caps"></table></section>
</main>
<script>
const q=new URLSearchParams(location.search).get('token');
const e=s=>String(s??'—').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const usd=v=>v==null?'—':v>=1e6?'$'+(v/1e6).toFixed(2)+'M':v>=1e3?'$'+(v/1e3).toFixed(1)+'K':'$'+Number(v).toFixed(0);
const pct=v=>v==null?'—':Number(v).toFixed(0)+'%';
const tbl=(id,head,rows)=>document.getElementById(id).innerHTML='<tr>'+head.map(h=>'<th>'+h+'</th>').join('')+'</tr>'+(rows.length?rows.join(''):'<tr><td class="mut" colspan="'+head.length+'">No data yet</td></tr>');
async function load(){
 const r=await fetch('/api/stats?token='+encodeURIComponent(q||''));if(!r.ok){document.body.innerHTML='<p style="padding:24px">Unauthorised — open with ?token=DASHBOARD_TOKEN</p>';return}
 const d=await r.json();document.getElementById('ts').textContent='updated '+new Date(d.generatedAt).toLocaleTimeString();
 const c=d.counts;document.getElementById('kpis').innerHTML=[['Tokens scanned',c.scanned],['Filtered out',c.filtered],['Rejected (security)',c.rejected],['Security warnings',c.warnings],['Qualifying',c.qualified],['Opportunity alerts',c.alerts],['Urgent alerts',c.urgent],['Wallets observed',c.wallets],['Smart-money wallets',c.smart_wallets]].map(([k,v])=>'<div class="kpi"><b>'+e(v)+'</b><span>'+k+'</span></div>').join('');
 tbl('top',['Token','Score','Security','Status','Mint'],d.top.map(t=>'<tr><td>'+e(t.symbol)+'</td><td>'+e(t.latest_score)+'</td><td class="'+t.latest_security+'">'+e(t.latest_security)+'</td><td>'+e(t.status)+'</td><td class="mono"><a target="_blank" href="https://dexscreener.com/solana/'+t.mint+'">'+t.mint.slice(0,8)+'…</a></td></tr>'));
 tbl('nar',['Narrative','Stage','Tokens','Vol 24h','Catalyst'],d.narratives.map(n=>'<tr><td>'+e(n.name)+'</td><td>'+e(n.stage.replace(/_/g,' '))+'</td><td>'+n.token_count+'</td><td>'+usd(n.total_volume_24h)+'</td><td>'+(n.catalyst?(n.catalyst_verified?'✅ ':'❔ ')+e(n.catalyst).slice(0,40):'—')+'</td></tr>'));
 const p=d.perf;tbl('perf',['Cohort','n','Win','Median','Rug','Exec med'],[p.all,...p.byCohort,...p.byScore].map(s=>'<tr><td>'+e(s.cohort)+'</td><td>'+s.n+'</td><td>'+(s.winRate==null?'—':pct(s.winRate*100))+'</td><td>'+pct(s.medianRet)+'</td><td>'+(s.rugRate==null?'—':pct(s.rugRate*100))+'</td><td>'+pct(s.medianExec)+'</td></tr>'));
 tbl('prov',['Provider','Status','OK','Fail','Latency','Last error'],d.providers.map(x=>'<tr><td>'+e(x.provider)+'</td><td class="'+x.status+'">'+x.status+'</td><td>'+x.success_count+'</td><td>'+x.failure_count+'</td><td>'+e(x.avg_latency_ms)+'ms</td><td class="mut">'+e(x.last_error).slice(0,40)+'</td></tr>'));
 tbl('work',['Worker','Last beat','Done','Failed','Waiting','Active','Failed (q)'],Object.keys(d.queueCounts).map(k=>{const w=d.workers.find(x=>x.worker===k)||{};const qc=d.queueCounts[k];return '<tr><td>'+k+'</td><td>'+(w.last_beat?new Date(w.last_beat).toLocaleTimeString():'—')+'</td><td>'+e(w.processed)+'</td><td>'+e(w.failed)+'</td><td>'+qc.waiting+'</td><td>'+qc.active+'</td><td>'+qc.failed+'</td></tr>'}));
 tbl('caps',['Capability','Configured'],Object.entries(d.capabilities).map(([k,v])=>'<tr><td>'+k+'</td><td class="'+(v?'healthy':'degraded')+'">'+(v?'yes':'no — data marked UNAVAILABLE')+'</td></tr>'));
}
load();setInterval(load,15000);
</script></body></html>`;

export function startDashboard() {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/healthz') { await query('SELECT 1'); res.writeHead(200).end('ok'); return; }
      if (!authorised(req)) { res.writeHead(401, { 'content-type': 'text/plain' }).end('unauthorised'); return; }
      if (url.pathname === '/api/stats') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(await stats())); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PAGE);
    } catch (e) {
      logger.error({ err: (e as Error).message }, 'dashboard error');
      res.writeHead(500).end('error');
    }
  });
  server.listen(env.DASHBOARD_PORT, () => logger.info({ port: env.DASHBOARD_PORT }, 'dashboard listening'));
  return server;
}
