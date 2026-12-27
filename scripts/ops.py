"""Operations for the GitHub Actions deployment (spec v2: health report, outage warnings, kill switch, SARS trade log).

Research only: nothing here buys, sells, swaps or signs anything. Trades are ones the user made by hand and logged.
Needs DATABASE_URL (and TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID to send). Uses the psql CLI, so no extra packages.

Usage:
  python3 scripts/ops.py record-run "<summary line>"   # after each scan: log it, warn on data-source outages
  python3 scripts/ops.py daily-report [--if-due]        # send the daily report (--if-due: once a day, from 05:13 UTC)
  python3 scripts/ops.py log-trade                      # read trade fields from the workflow_dispatch event (never from argv/env, so they stay out of public logs)
  python3 scripts/ops.py trades-csv                     # send trades.csv + gains.csv (FIFO, ZAR) to Telegram

The repository is public, so this script never prints trade details or totals to the log; they go only to Telegram.
"""
import csv, datetime as dt, io, json, os, re, subprocess, sys, time, urllib.parse, urllib.request
from decimal import Decimal, InvalidOperation

DB = os.environ.get('DATABASE_URL', '')
TOKEN = os.environ.get('TELEGRAM_BOT_TOKEN', '').strip()
CHAT = os.environ.get('TELEGRAM_CHAT_ID', '').strip()
PAUSED = (os.environ.get('ALERTS_PAUSED') or os.environ.get('PAUSED') or '').strip().lower() in ('true', '1', 'yes', 'on')
UA = {'User-Agent': 'solana-hunter-ops/1.0'}
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


# ---------------------------------------------------------------- database (psql; variables are quoted by psql itself)
def sql(query: str, **params) -> list[list[str]]:
    args = ['psql', DB, '-qAtX', '-F', '\t', '-v', 'ON_ERROR_STOP=1']
    for k, v in params.items():
        args += ['-v', f'{k}={"" if v is None else v}']
    out = subprocess.run(args + ['-f', '-'], input=query, capture_output=True, text=True)
    if out.returncode != 0:
        raise SystemExit(f'database query failed: {out.stderr.strip()[:300]}')
    return [line.split('\t') for line in out.stdout.splitlines() if line]


def ensure_tables():
    subprocess.run(['psql', DB, '-qX', '-v', 'ON_ERROR_STOP=1', '-f', os.path.join(ROOT, 'migrations', '005_ops.sql')],
                   check=True, capture_output=True)


# ---------------------------------------------------------------- telegram
def tg(method: str, data: dict, files=None):
    url = f'https://api.telegram.org/bot{TOKEN}/{method}'
    for attempt in range(4):
        try:
            if files:
                boundary = 'ops' + str(time.time_ns())
                body = io.BytesIO()
                for k, v in data.items():
                    body.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
                for k, (name, content) in files.items():
                    body.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"; filename="{name}"\r\n'
                               f'Content-Type: text/csv\r\n\r\n'.encode() + content + b'\r\n')
                body.write(f'--{boundary}--\r\n'.encode())
                req = urllib.request.Request(url, body.getvalue(), {'Content-Type': f'multipart/form-data; boundary={boundary}'})
            else:
                req = urllib.request.Request(url, urllib.parse.urlencode(data).encode())
            with urllib.request.urlopen(req, timeout=30) as r:
                if json.load(r).get('ok'):
                    time.sleep(1)
                    return
        except Exception as e:  # the token is never printed
            print(f'telegram {method} failed (attempt {attempt + 1}): {type(e).__name__}')
        time.sleep(2 ** attempt * 2)
    raise SystemExit('telegram send failed after retries')


def send(text: str):
    if not TOKEN or not CHAT:
        raise SystemExit('TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set')
    cur = ''
    for line in text.splitlines(keepends=True):
        if len(cur) + len(line) > 3800:
            tg('sendMessage', {'chat_id': CHAT, 'text': cur, 'disable_web_page_preview': 'true'})
            cur = ''
        cur += line
    if cur.strip():
        tg('sendMessage', {'chat_id': CHAT, 'text': cur, 'disable_web_page_preview': 'true'})


# ---------------------------------------------------------------- scan runs + outage warnings
def parse_summary(line: str) -> dict:
    g = lambda pat: (m.group(1) if (m := re.search(pat, line)) else None)
    seen, analysed, alerts = g(r'Discovery: (\d+) tokens seen'), g(r'analysed=(\d+)'), g(r'NEW ALERTS=(\d+)')
    return {'ok': line.startswith('exit=0'), 'seen': int(seen) if seen else None, 'analysed': int(analysed) if analysed else None,
            'alerts': int(alerts) if alerts else None, 'weather': g(r'weather=(\w+)')}


def record_run(line: str):
    ensure_tables()
    p = parse_summary(line)
    sql("INSERT INTO scan_runs (ok, tokens_seen, analysed, alerts, weather, summary) VALUES "
        "(:'ok'::boolean, NULLIF(:'seen','')::int, NULLIF(:'an','')::int, NULLIF(:'al','')::int, NULLIF(:'w',''), :'line')",
        ok='true' if p['ok'] else 'false', seen=p['seen'], an=p['analysed'], al=p['alerts'], w=p['weather'], line=line[:2000])
    # Warn once when the data sources go dark (not on every 15-minute run while they stay down).
    last = sql("SELECT coalesce(tokens_seen,-1), coalesce(weather,'') FROM scan_runs ORDER BY ran_at DESC LIMIT 4")
    seen = [int(r[0]) for r in last]
    if p['ok'] and len(seen) >= 2 and seen[0] == 0 and seen[1] != 0:
        send('⚠️ SCANNER WARNING: the coin data sources (DexScreener / Jupiter) returned no coins this scan. '
             'Alerts may be missed until they come back. You will not be warned again while this continues.')
    weathers = [r[1] for r in last]
    if len(weathers) == 4 and weathers[:3] == ['UNKNOWN'] * 3 and weathers[3] != 'UNKNOWN':
        send('⚠️ SCANNER WARNING: the market check (SOL/BTC prices) has failed 3 scans in a row. '
             'Alerts will carry a market warning until it works again.')
    print('run recorded')


# ---------------------------------------------------------------- daily report
def fmt_usd(v) -> str:
    try:
        v = float(v)
    except (TypeError, ValueError):
        return 'UNKNOWN'
    return f'${v / 1e6:.2f}M' if v >= 1e6 else f'${v / 1e3:.1f}K' if v >= 1e3 else f'${v:,.0f}'


def daily_report(if_due: bool = False):
    ensure_tables()
    sql("CREATE TABLE IF NOT EXISTS daily_reports (day DATE PRIMARY KEY, sent_at TIMESTAMPTZ NOT NULL DEFAULT now())")
    if if_due:
        # Called after every scan: send once per day, from 05:13 UTC (about 07:13 South Africa time).
        now = dt.datetime.now(dt.timezone.utc)
        if (now.hour, now.minute) < (5, 13):
            return
        if sql("SELECT 1 FROM daily_reports WHERE day = (now() AT TIME ZONE 'UTC')::date"):
            return
    today = dt.datetime.now(dt.timezone.utc)
    L = [f'📊 DAILY REPORT — {today:%d %b %Y} (last 24 hours)', '']
    L.append('🛑 ALERTS ARE PAUSED (stop switch is on). Scans still run and log data.' if PAUSED
             else '✅ Messages are ON: 80+ alerts, and short WATCH messages (Solana 50+, Base/BNB 25+) for coins that pass the security gate.')
    L.append('')

    # Scanner health
    runs = sql("SELECT count(*), count(*) FILTER (WHERE NOT ok), coalesce(sum(alerts),0), "
               "count(*) FILTER (WHERE tokens_seen=0), (SELECT weather FROM scan_runs ORDER BY ran_at DESC LIMIT 1) "
               "FROM scan_runs WHERE ran_at > now() - interval '24 hours'")[0]
    n, failed, alerts, empty, weather = int(runs[0]), int(runs[1]), int(runs[2]), int(runs[3]), runs[4] or 'UNKNOWN'
    L.append('SCANNER HEALTH')
    L.append(f'• Scans run: {n} (about 96 expected; GitHub sometimes skips or delays scheduled runs)')
    L.append(f'• Failed scans: {failed}' + (' ⚠️' if failed else ''))
    if empty:
        L.append(f'• Scans where the data sources returned no coins: {empty} ⚠️')
    prov = sql("SELECT provider, status, coalesce(last_error,''), "
               "(last_failure_at > now() - interval '24 hours')::text FROM provider_health ORDER BY provider")
    names = {'dexscreener': 'DexScreener', 'jupiter': 'Jupiter', 'jupiter_quote': 'Jupiter sell test', 'rugcheck': 'RugCheck'}
    parts = []
    for name, status, err, recent in prov:
        if name not in names:
            continue
        parts.append(f'{names[name]} {"✅" if status == "healthy" and recent != "true" else "⚠️ " + (err[:40] or status)}')
    L.append('• Data sources: ' + (', '.join(parts) if parts else 'no health data yet'))
    L.append(f'• Market weather at last scan: {weather}')
    L.append('')

    # What was found
    rows = sql("""SELECT DISTINCT ON (s.mint) s.mint, coalesce(t.symbol,'?'), s.total, s.security_classification, s.verdict,
                    (SELECT market_cap FROM token_snapshots x WHERE x.mint=s.mint ORDER BY taken_at DESC LIMIT 1), t.chain
                  FROM opportunity_scores s JOIN tokens t ON t.mint=s.mint
                  WHERE s.created_at > now() - interval '24 hours' AND s.score_version=2
                  ORDER BY s.mint, s.created_at DESC""")
    gates = {g: sum(1 for r in rows if r[3] == g) for g in ('PASS', 'WARNING', 'REJECT')}
    L.append('COINS ANALYSED')
    L.append(f'• {len(rows)} coins scored · security gate: {gates["PASS"]} pass, {gates["WARNING"]} warning, {gates["REJECT"]} rejected')
    L.append(f'• 80+ alerts sent: {alerts}')
    per = {c: sum(1 for r in rows if r[6] == c) for c in ('solana', 'base', 'bsc')}
    L.append(f'• By chain: Solana {per["solana"]} · Base {per["base"]} · BNB Chain {per["bsc"]}')
    top = sorted((r for r in rows if r[3] != 'REJECT' and r[6] == 'solana'), key=lambda r: -float(r[2]))[:5]
    if top:
        L.append('• Highest Solana scores (below 80 = not an alert, just for your information):')
        for mint, sym, total, gate, verdict, mcap, _ in top:
            L.append(f'   {sym} — {float(total):.0f}/100, gate {gate}, mcap {fmt_usd(mcap)}')
            L.append(f'   {mint}')
    evm = sorted((r for r in rows if r[3] != 'REJECT' and r[6] in ('base', 'bsc')), key=lambda r: -float(r[2]))[:3]
    if evm:
        L.append('• Highest Base/BNB scores (these chains can score at most 38 — less data exists there):')
        for mint, sym, total, gate, verdict, mcap, chain in evm:
            L.append(f'   {sym} ({"Base" if chain == "base" else "BNB Chain"}) — {float(total):.0f}/38, gate {gate}, mcap {fmt_usd(mcap)}')
            L.append(f'   {mint}')
    L.append('')

    # Outcomes (spec v2 §10): how earlier coins actually did, measured on time
    oc = sql("""SELECT count(*), count(*) FILTER (WHERE ret_24h > 0), percentile_cont(0.5) WITHIN GROUP (ORDER BY ret_24h),
                  count(*) FILTER (WHERE peak_price >= entry_price*2), count(*) FILTER (WHERE rugged)
                FROM historical_performance
                WHERE score_version=2 AND recorded_at BETWEEN now() - interval '8 days' AND now() - interval '24 hours'
                  AND (ret_24h IS NOT NULL OR rugged)""")[0]
    L.append('HOW EARLIER COINS DID (scored 1–8 days ago, price measured 24h after scoring)')
    if int(oc[0]) == 0:
        L.append('• No measured results yet for the new scoring — they start arriving 24h after it went live.')
    else:
        k = int(oc[0])
        med = f'{float(oc[2]):+.0f}%' if oc[2] else 'UNKNOWN'
        L.append(f'• {k} coins measured: {int(oc[1])} were up after 24h, median {med}; '
                 f'{int(oc[3])} reached 2x at a measured check; {int(oc[4])} died or were rugged.')
        best = sql("""SELECT coalesce(t.symbol,'?'), h.ret_24h, h.score FROM historical_performance h JOIN tokens t USING (mint)
                      WHERE h.score_version=2 AND h.ret_24h IS NOT NULL AND h.recorded_at > now() - interval '8 days'
                      ORDER BY h.ret_24h DESC LIMIT 1""")
        if best:
            L.append(f'• Best 24h result: {best[0][0]} {float(best[0][1]):+.0f}% (it had scored {float(best[0][2]):.0f})')
    base = sql("SELECT count(*) FROM historical_performance WHERE score_version=2 AND recorded_at < now() - interval '7 days'")[0][0]
    L.append(f'• Coins with a full 7-day result: {base} (target odds in alerts need 30 with a similar score)')
    proven = sql("SELECT count(*) FROM tracked_wallets WHERE classification IN ('VERIFIED_PERFORMER','EARLY_ENTRY_SPECIALIST')")[0][0]
    L.append(f'• Proven smart-money wallets so far: {proven}')
    L.append('')

    # Trade log
    t = sql("""SELECT count(*), count(*) FILTER (WHERE sol_usd IS NULL OR usd_zar IS NULL)
               FROM trades WHERE date_trunc('month', traded_at) = date_trunc('month', now())""")[0]
    L.append('YOUR TRADE LOG (trades you made yourself and logged)')
    probe = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=2)
    px_ok, fx_ok = sol_usd_at(probe)[0] is not None, usd_zar_on(probe.date())[0] is not None
    L.append(f'• Price sources for logging trades: SOL price {"✅" if px_ok else "⚠️ not answering"}, USD/ZAR {"✅" if fx_ok else "⚠️ not answering"}')
    L.append(f'• Trades logged this month: {t[0]}' + (f' — {t[1]} still missing a price (UNKNOWN)' if int(t[1]) else ''))
    L.append('')
    L.append('Research only. Nothing here is a guarantee; most new coins fail. No trade is ever made for you.')
    send('\n'.join(L))
    sql("INSERT INTO daily_reports (day) VALUES ((now() AT TIME ZONE 'UTC')::date) ON CONFLICT DO NOTHING")
    print('daily report sent')


# ---------------------------------------------------------------- trade log
B58 = re.compile(r'^[1-9A-HJ-NP-Za-km-z]{32,44}$')


def get_json(url: str):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=20) as r:
        return json.load(r)


def sol_usd_at(when: dt.datetime):
    """SOL/USD at the trade minute (Coinbase 1-minute candle), else that day's CoinGecko price. None = UNKNOWN."""
    try:
        start = when.replace(second=0, microsecond=0)
        c = get_json('https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=60'
                     f'&start={start:%Y-%m-%dT%H:%M:%SZ}&end={(start + dt.timedelta(minutes=5)):%Y-%m-%dT%H:%M:%SZ}')
        if c:
            row = min(c, key=lambda k: abs(k[0] - start.timestamp()))
            return Decimal(str(row[4])), 'Coinbase SOL-USD 1m close'
    except Exception:
        pass
    try:
        d = get_json(f'https://api.coingecko.com/api/v3/coins/solana/history?date={when:%d-%m-%Y}&localization=false')
        return Decimal(str(d['market_data']['current_price']['usd'])), 'CoinGecko SOL daily price'
    except Exception:
        return None, None


def usd_zar_on(day: dt.date):
    """USD/ZAR reference rate (ECB via frankfurter; the latest published rate on or before the day). None = UNKNOWN."""
    try:
        d = get_json(f'https://api.frankfurter.app/{day:%Y-%m-%d}?from=USD&to=ZAR')
        return Decimal(str(d['rates']['ZAR'])), f'ECB reference rate {d.get("date", day)}'
    except Exception:
        return None, None


def num(v, name, allow_zero=False):
    try:
        d = Decimal(str(v).replace(',', '').strip())
    except InvalidOperation:
        raise SystemExit(f'{name} is not a number')
    if d < 0 or (d == 0 and not allow_zero):
        raise SystemExit(f'{name} must be {"0 or more" if allow_zero else "more than 0"}')
    return d


def log_trade():
    ensure_tables()
    ev = json.load(open(os.environ['GITHUB_EVENT_PATH'])).get('inputs') or {}
    side = (ev.get('side') or '').strip().lower()
    if side not in ('buy', 'sell'):
        raise SystemExit('side must be buy or sell')
    mint = (ev.get('mint') or '').strip()
    if not B58.match(mint):
        raise SystemExit('mint address does not look like a Solana address')
    symbol = (ev.get('symbol') or '').strip()[:20] or '?'
    tokens = num(ev.get('token_amount'), 'token_amount')
    sol = num(ev.get('sol_amount'), 'sol_amount')
    fee = num(ev.get('fee_sol') or '0', 'fee_sol', allow_zero=True)
    when_s = (ev.get('time_utc') or '').strip()
    try:
        when = dt.datetime.strptime(when_s, '%Y-%m-%d %H:%M').replace(tzinfo=dt.timezone.utc) if when_s else dt.datetime.now(dt.timezone.utc)
    except ValueError:
        raise SystemExit('time_utc must look like 2026-12-15 14:30 (UTC), or be left empty for now')
    if when > dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=5):
        raise SystemExit('time_utc is in the future')
    px, px_src = sol_usd_at(when)
    fx, fx_src = usd_zar_on(when.date())
    rid = sql("""INSERT INTO trades (traded_at, side, symbol, mint, token_amount, sol_amount, fee_sol, sol_usd, sol_usd_source, usd_zar, usd_zar_source, notes)
                 VALUES (:'t'::timestamptz, :'side', :'sym', :'mint', :'tok'::numeric, :'sol'::numeric, :'fee'::numeric,
                         NULLIF(:'px','')::numeric, NULLIF(:'pxs',''), NULLIF(:'fx','')::numeric, NULLIF(:'fxs',''), NULLIF(:'notes',''))
                 RETURNING id""",
              t=when.isoformat(), side=side, sym=symbol, mint=mint, tok=tokens, sol=sol, fee=fee,
              px=px, pxs=px_src, fx=fx, fxs=fx_src, notes=(ev.get('notes') or '').strip()[:300])[0][0]
    usd = sol * px if px else None
    zar = usd * fx if usd and fx else None
    msg = [f'🧾 Trade #{rid} logged: {side.upper()} {tokens.normalize():f} {symbol} for {sol.normalize():f} SOL '
           f'(fee {fee.normalize():f} SOL) at {when:%Y-%m-%d %H:%M} UTC',
           f'SOL price: {"$" + format(px, ".2f") + " (" + px_src + ")" if px else "UNKNOWN — could not fetch; fix before tax time"}',
           f'USD/ZAR: {format(fx, ".4f") + " (" + fx_src + ")" if fx else "UNKNOWN — could not fetch"}',
           f'Value: {"$" + format(usd, ",.2f") if usd else "UNKNOWN"} = {"R" + format(zar, ",.2f") if zar else "UNKNOWN"}',
           'You made this trade yourself; this system only records it.']
    send('\n'.join(msg))
    print(f'trade #{rid} logged')  # details stay out of the public log


def tax_year(d: dt.datetime) -> str:
    """South African tax year: 1 March to end of February, named by the year it ends."""
    return f'{d.year + 1 if d.month >= 3 else d.year}'


def trades_csv():
    ensure_tables()
    rows = sql("""SELECT id, traded_at, side, symbol, mint, token_amount, sol_amount, fee_sol, coalesce(sol_usd::text,''),
                         coalesce(sol_usd_source,''), coalesce(usd_zar::text,''), coalesce(usd_zar_source,''), coalesce(notes,'')
                  FROM trades ORDER BY traded_at, id""")
    if not rows:
        send('🧾 Trade log: no trades logged yet, so there is no CSV to send.')
        print('no trades')
        return
    D = lambda s: Decimal(s) if s else None
    t_out, g_out = io.StringIO(), io.StringIO()
    tw, gw = csv.writer(t_out), csv.writer(g_out)
    tw.writerow(['id', 'time_utc', 'tax_year_ending', 'side', 'symbol', 'mint', 'token_amount', 'sol_amount', 'fee_sol',
                 'sol_usd', 'value_usd', 'fee_usd', 'usd_zar', 'value_zar', 'fee_zar', 'sol_usd_source', 'usd_zar_source', 'notes'])
    gw.writerow(['sell_id', 'time_utc', 'tax_year_ending', 'symbol', 'mint', 'tokens_sold', 'proceeds_zar_after_fee',
                 'cost_zar_fifo_incl_fees', 'gain_zar', 'note'])
    lots: dict[str, list] = {}
    for (rid, ts, side, sym, mint, tok, sol, fee, px, pxs, fx, fxs, notes) in rows:
        when = dt.datetime.fromisoformat(ts.replace(' ', 'T'))
        tok, sol, fee, px, fx = Decimal(tok), Decimal(sol), Decimal(fee), D(px), D(fx)
        usd = sol * px if px else None
        fee_usd = fee * px if px else None
        zar = usd * fx if usd is not None and fx else None
        fee_zar = fee_usd * fx if fee_usd is not None and fx else None
        q = lambda v: '' if v is None else f'{v:.2f}'
        tw.writerow([rid, when.strftime('%Y-%m-%d %H:%M'), tax_year(when), side, sym, mint, f'{tok:f}', f'{sol:f}', f'{fee:f}',
                     px if px else 'UNKNOWN', q(usd) or 'UNKNOWN', q(fee_usd) or 'UNKNOWN', fx if fx else 'UNKNOWN',
                     q(zar) or 'UNKNOWN', q(fee_zar) or 'UNKNOWN', pxs, fxs, notes])
        book = lots.setdefault(mint, [])
        if side == 'buy':
            cost = zar + fee_zar if zar is not None and fee_zar is not None else None
            book.append([tok, cost / tok if cost is not None else None])
            continue
        left, cost, unknown = tok, Decimal(0), False
        while left > 0 and book:
            lot = book[0]
            take = min(left, lot[0])
            if lot[1] is None:
                unknown = True
            else:
                cost += take * lot[1]
            lot[0] -= take
            left -= take
            if lot[0] <= 0:
                book.pop(0)
        note = []
        if left > 0:
            unknown = True
            note.append(f'{left:f} tokens sold with no logged buy')
        proceeds = zar - fee_zar if zar is not None and fee_zar is not None else None
        if proceeds is None:
            note.append('sell price UNKNOWN')
        if unknown:
            note.append('cost basis incomplete (a price or buy is missing)')
        gain = proceeds - cost if proceeds is not None and not unknown else None
        gw.writerow([rid, when.strftime('%Y-%m-%d %H:%M'), tax_year(when), sym, mint, f'{tok:f}', q(proceeds) or 'UNKNOWN',
                     '' if unknown else q(cost), q(gain) or 'UNKNOWN', '; '.join(note)])
    stamp = dt.date.today().isoformat()
    tg('sendDocument', {'chat_id': CHAT, 'caption': f'Trade log ({len(rows)} trades), USD and ZAR, {stamp}'},
       {'document': (f'trades-{stamp}.csv', t_out.getvalue().encode())})
    tg('sendDocument', {'chat_id': CHAT, 'caption': 'Gains per sale in ZAR, first-in-first-out cost. A record to give your '
                        'tax practitioner, not tax advice. UNKNOWN cells must be filled in before filing.'},
       {'document': (f'gains-fifo-{stamp}.csv', g_out.getvalue().encode())})
    print('trade csv sent')


if __name__ == '__main__':
    if not DB:
        raise SystemExit('DATABASE_URL not set')
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'record-run' and len(sys.argv) > 2:
        record_run(sys.argv[2])
    elif cmd == 'daily-report':
        daily_report(if_due='--if-due' in sys.argv)
    elif cmd == 'log-trade':
        log_trade()
    elif cmd == 'trades-csv':
        trades_csv()
    else:
        raise SystemExit(__doc__)
