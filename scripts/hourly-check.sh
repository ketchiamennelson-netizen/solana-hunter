#!/usr/bin/env bash
# Hourly scan for the chat-driven setup: starts Postgres/Redis if needed, runs one
# live scan, and writes any report scoring >= MIN_SCORE (not REJECT, not AVOID)
# that has not been sent before to alerts-to-send/*.txt. Prints a one-line summary.
set -u
cd "$(dirname "$0")/.."
MIN_SCORE="${MIN_SCORE:-80}"  # spec v2 §8: only high-confidence alerts (80+)
# Spec v2 (15 Dec): EARLY / NEW NARRATIVE / MOMENTUM calls are retired (below the 80 bar; §13 anti-FOMO).
# They are still computed for the log line; set LEGACY_CALLS=1 to send them again.
export LEGACY_CALLS="${LEGACY_CALLS:-0}"
OUT=alerts-to-send; SENT=sent-alerts.txt; LOG=last-scan.txt
mkdir -p "$OUT"; touch "$SENT"
# Messages are recorded as sent when written, so one that failed to send must stay for the next try, not be deleted.
[ "${CI:-}" = "true" ] || rm -f "$OUT"/*.txt

if [ "${CI:-}" != "true" ]; then   # local chat container: start our own Postgres/Redis
if [ ! -f /tmp/pgdata/PG_VERSION ]; then
  rm -rf /tmp/pgdata; mkdir -p /tmp/pgdata; chown postgres /tmp/pgdata
  runuser -u postgres -- /usr/lib/postgresql/16/bin/initdb -D /tmp/pgdata -A trust >/dev/null
  NEWDB=1
fi
if ! pg_isready -h /tmp -q; then
  rm -f /tmp/pgdata/postmaster.pid
  runuser -u postgres -- /usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pgdata -l /tmp/pgdata/log -o '-k /tmp' start >/dev/null
fi
redis-cli ping >/dev/null 2>&1 || redis-server --daemonize yes --port 6379 >/dev/null
for i in 1 2 3 4 5 6 7 8 9 10; do pg_isready -h /tmp -q && redis-cli ping >/dev/null 2>&1 && break; sleep 1; done
[ "${NEWDB:-0}" = 1 ] && psql -h /tmp -U postgres -qc "create database hunter" >/dev/null
fi
[ -d node_modules ] || npm ci --silent >/dev/null 2>&1

NODE_USE_ENV_PROXY=1 SCAN_LIMIT="${SCAN_LIMIT:-10}" timeout 700 npm run -s scan:once > "$LOG" 2>&1
code=$?

# On GitHub Actions the disk is temporary, so the "already sent" list lives in the database.
if [ "${CI:-}" = "true" ]; then
  psql "$DATABASE_URL" -qAtc "select key from sent_alert_keys" > "$SENT" || { echo "exit=1 | could not read sent_alert_keys"; exit 1; }
  cp "$SENT" "$SENT.before"
fi

python3 -I - "$LOG" "$OUT" "$SENT" "$MIN_SCORE" "$code" <<'PY'
import re, sys, pathlib
log, out, sent, min_score, code = sys.argv[1], pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
text = open(log, encoding='utf-8', errors='replace').read()
seen = re.search(r'^Discovery: .*$', text, re.M)
blocks = re.split(r'^={80}$', text, flags=re.M)[1:]
already = set(sent.read_text().split())

import json, time, urllib.request, urllib.parse, datetime
def norm(x): return re.sub(r'[^a-z0-9]', '', (x or '').lower())
def originality(name, sym, mint, launch_ms, chain='solana'):
    """Earlier tokens (any chain) with the same name or ticker, from DexScreener search.
    Returns (prior, later, ok). ok=False means the check failed: UNKNOWN, never treated as original."""
    pairs = []
    for q in {name, sym}:
        if not q: continue
        try:
            r = urllib.request.Request('https://api.dexscreener.com/latest/dex/search?q=' + urllib.parse.quote(q),
                                       headers={'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json'})
            pairs += json.load(urllib.request.urlopen(r, timeout=20)).get('pairs') or []
        except Exception:
            return None, None, False, None
        time.sleep(0.3)
    first, mc = {}, {}
    for x in pairs:
        bt = x.get('baseToken') or {}; addr = bt.get('address'); ts = x.get('pairCreatedAt')
        if not addr or addr.lower() == mint.lower() or not ts: continue
        if norm(bt.get('symbol')) != norm(sym) and norm(bt.get('name')) != norm(name): continue
        first[addr] = min(ts, first.get(addr, ts))
        if x.get('chainId') == chain: mc[addr] = max(x.get('marketCap') or 0, mc.get(addr, 0))
    prior = sum(1 for t in first.values() if t < launch_ms - 60_000)
    earlier_sol = [(mc[a], a) for a in mc if first[a] < launch_ms - 60_000]
    leader = max(earlier_sol) if earlier_sol else None
    return prior, len(first) - prior, True, leader

import html as _html
def about(mint, chain='solana'):
    """What the project says it is, from its own links (Jupiter token data, or DexScreener for Base/BNB coins,
    + its website's description). Project-supplied and unverified; empty fields are reported as not found, never guessed."""
    lines = []
    try:
        if chain == 'solana':
            r = urllib.request.Request('https://lite-api.jup.ag/tokens/v2/search?query=' + mint, headers={'User-Agent': 'Mozilla/5.0'})
            t = next((x for x in json.load(urllib.request.urlopen(r, timeout=20)) if x.get('id') == mint), {})
        else:
            r = urllib.request.Request(f'https://api.dexscreener.com/tokens/v1/{chain}/{mint}', headers={'User-Agent': 'Mozilla/5.0'})
            info = next((x.get('info') or {} for x in json.load(urllib.request.urlopen(r, timeout=20)) if x.get('info')), {})
            soc = {s.get('type'): s.get('url') for s in info.get('socials') or []}
            t = {'twitter': soc.get('twitter'), 'telegram': soc.get('telegram'), 'website': ((info.get('websites') or [{}])[0]).get('url')}
    except Exception:
        return '\n\nABOUT: ❔ project info unavailable'
    x, web, tg = t.get('twitter'), t.get('website'), t.get('telegram')
    desc = ''
    if web:
        try:
            r = urllib.request.Request(web, headers={'User-Agent': 'Mozilla/5.0'})
            page = urllib.request.urlopen(r, timeout=15).read(300_000).decode('utf-8', 'replace')
            m = (re.search(r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']+)', page, re.I)
                 or re.search(r'<meta[^>]+property=["\']og:description["\'][^>]+content=["\']([^"\']+)', page, re.I)
                 or re.search(r'<title>([^<]+)</title>', page, re.I))
            if m: desc = _html.unescape(m.group(1)).strip()[:280]
        except Exception:
            pass
    lines.append('ABOUT (project-supplied, unverified):')
    lines.append('• Website says: ' + (desc if desc else ('no description found' if web else 'no website')))
    lines.append('• X: ' + (x or 'none') + ' · Website: ' + (web or 'none') + ' · Telegram: ' + (tg or 'none'))
    if not (x or web or tg): lines.append('• ⚠️ No socials or website at all — nothing behind the coin but trading.')
    return '\n\n' + '\n'.join(lines)
CHAIN_NAMES = {'solana': 'Solana', 'base': 'Base', 'bsc': 'BNB Chain'}
def finish(b, mint, chain='solana'):
    banner = '' if weather == 'CLEAR' else weather_msg + '\n\n'
    where = '' if chain == 'solana' else f' ({CHAIN_NAMES[chain]} — not a Solana address)'
    return banner + f'CA (copy this exact address){where}: {mint}\n\n' + b + about(mint, chain) + '\n'

def market_weather():
    """Market weather from SOL and BTC (cbBTC on Solana) price moves, DexScreener deepest USDC/USDT pair.
    STORM = dumping hard: NEW NARRATIVE and MOMENTUM calls are held back. RAINY = falling: warning on every alert.
    If the check fails the weather is UNKNOWN and is treated as RAINY (a warning), never as CLEAR."""
    ch = {}
    for sym, mint in (('SOL', 'So11111111111111111111111111111111111111112'),
                      ('BTC', 'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij')):
        try:
            r = urllib.request.Request('https://api.dexscreener.com/latest/dex/tokens/' + mint, headers={'User-Agent': 'Mozilla/5.0'})
            ps = [x for x in json.load(urllib.request.urlopen(r, timeout=20)).get('pairs') or []
                  if x.get('chainId') == 'solana' and (x.get('baseToken') or {}).get('address') == mint
                  and (x.get('quoteToken') or {}).get('symbol') in ('USDC', 'USDT')]
            # Deepest pair that reports all three moves (a quiet pool can omit h1; a missing move is not a calm one).
            ps = [x for x in ps if all(k in (x.get('priceChange') or {}) for k in ('h1', 'h6', 'h24'))]
            p = max(ps, key=lambda x: (x.get('liquidity') or {}).get('usd', 0))
            pc = p.get('priceChange') or {}
            ch[sym] = (float(p['priceUsd']), float(pc['h1']), float(pc['h6']), float(pc['h24']))
        except Exception:
            return 'UNKNOWN', 'MARKET WEATHER: ❔ UNKNOWN — could not check SOL/BTC prices. Treat the market as risky.'
    sol, btc = ch['SOL'], ch['BTC']
    fmt = lambda n, c: f"{n} ${c[0]:,.2f} (1h {c[1]:+.1f}% · 6h {c[2]:+.1f}% · 24h {c[3]:+.1f}%)"
    moves = fmt('SOL', sol) + ' · ' + fmt('BTC', btc)
    if sol[3] <= -8 or sol[1] <= -3 or btc[3] <= -7 or btc[1] <= -3:
        return 'STORM', ('⛈️ MARKET WEATHER: STORM — the whole market is dumping hard right now. ' + moves +
                         '\nMemecoins usually fall 2-5x harder than SOL. Very high risk: waiting is usually the better move. New-narrative and momentum calls are paused until it calms down.')
    if sol[3] <= -4 or sol[2] <= -3 or sol[1] <= -1.5 or btc[3] <= -4 or btc[2] <= -3 or btc[1] <= -1.5:
        return 'RAINY', ('🌧️ MARKET WEATHER: FALLING — SOL/BTC are dropping. ' + moves +
                         '\nMemecoins usually fall harder than SOL when it drops. Higher risk than usual: consider waiting or using a smaller size.')
    return 'CLEAR', '☀️ MARKET WEATHER: CALM — ' + moves
weather, weather_msg = market_weather()
open('market-weather.txt', 'w').write(weather_msg + '\n')
held = 0
rows, new, early_new, mom_new, fresh_new = [], 0, 0, 0, 0
fresh_best = []
def money(x):
    m = re.match(r'\$([\d.]+)([KMB]?)', x or '')
    return float(m.group(1)) * {'':1,'K':1e3,'M':1e6,'B':1e9}[m.group(2)] if m else 0.0
EARLY_MIN, EARLY_MAX_AGE = 60, 12.0
WATCH_MIN = int(__import__('os').environ.get('WATCH_MIN', '50'))
# Base/BNB coins can score at most 38 (see SCORE CEILING in their report), so their WATCH bar is lower. Security must still be PASS.
WATCH_MIN_EVM = int(__import__('os').environ.get('WATCH_MIN_EVM', '25'))
watch_new = 0
def short_watch(b, mint, chain='solana'):
    """A short WATCH message: the key facts, the risks found, and the links. Built only from the scan's own report."""
    pick = lambda label: (m.group(1).strip() if (m := re.search(r'^' + label + r': (.*)$', b, re.M)) else 'UNKNOWN')
    ceiling = '' if chain == 'solana' else f' (the most a {CHAIN_NAMES[chain]} coin can score here is {pick("SCORE CEILING").split(" ")[0]})'
    L = [f"👀 WATCH: {pick('TOKEN NAME')} ({pick('TICKER')})" + ('' if chain == 'solana' else f" — {CHAIN_NAMES[chain]}"), '',
         'Watch only, NOT a buy signal. It passed every security check and scored ' + pick('OPPORTUNITY SCORE').split(' — ')[0]
         + (' (alerts need 80)' if chain == 'solana' else ceiling) + '. Most new coins still fail.', '',
         f"Market cap: {pick('CURRENT MARKET CAP')}", f"Liquidity: {pick('LIQUIDITY')}",
         f"Age: {pick('LAUNCH TIME')}", f"Holders: {pick('HOLDER COUNT')}",
         f"Sell test: {pick('SELL TEST [^:]*')}",
         f"Creator: {pick('CREATOR HISTORY')}", f"Danger signs: {pick('DANGER SIGNS')}", '',
         'Track record: in our own logged results most coins, including ones that looked clean, lost most of their value within a day.', '']
    if chain != 'solana':
        L += [f"Chain: {pick('CHAIN')}", f"Owner: {pick('CONTRACT OWNER')}", f"Buy/sell tax: {pick('BUY TAX / SELL TAX')}", '']
    good = [l for l in b.splitlines() if l.startswith('• ') and re.search(r' \d+(\.\d+)?/\d+:', l)]
    if good:
        L.append('Score parts:'); L += good; L.append('')
    risks = [l for l in b.splitlines() if l[:2] in ('⚠️', '❔', '👤') or l.startswith('⚠')]
    L.append('Risks found:' if risks else 'Risks found: none by these checks (not a guarantee)')
    L += risks[:8]
    for extra in ('COPYCAT WARNING', 'ORIGINALITY'):
        m = re.search(r'^.*' + extra + r'.*$', b, re.M)
        if m: L += ['', m.group(0)]
    return finish('\n'.join(L), mint, chain)
FRESH_MIN = int(__import__('os').environ.get('FRESH_MIN', '50'))
for b in blocks:
    b = '\n'.join(l for l in b.splitlines() if not l.startswith(('{"level"', 'Coin analysis:', 'Outcome tracking:', 'Wallet grading:', 'EVM discovery ', 'Narratives:', 'Discovery:'))).strip()
    cm = re.search(r'^CHAIN: (Base|BNB Chain)', b, re.M)
    chain = {'Base': 'base', 'BNB Chain': 'bsc'}[cm.group(1)] if cm else 'solana'
    fn = lambda prefix, m: f'{prefix}{"" if chain == "solana" else chain + "-"}{m}.txt'
    sc = re.search(r'OPPORTUNITY SCORE: ([\d.]+)/100.*', b); mint = re.search(r'MINT ADDRESS: (\S+)', b)
    tick = re.search(r'TICKER: (.*)', b); sec = re.search(r'SECURITY (?:GATE|CLASSIFICATION): \S+ (\w+)', b)
    verdict = re.search(r'FINAL VERDICT: (.*)', b)
    if not (sc and mint and verdict): continue  # a report cut off by the time limit is never used
    s = round(float(sc.group(1))); rows.append((s, (tick.group(1).strip() if tick else '?') + ('' if chain == 'solana' else f' ({chain})')))
    name = re.search(r'TOKEN NAME: (.*)', b); lt = re.search(r'LAUNCH TIME: \S+ (\d{4}-\d\d-\d\d \d\d:\d\d) UTC \(([\d.]+)h ago\)', b)
    prior = later = leader = None; orig_ok = False; copycat = False
    if name and tick and lt:
        launch_ms = datetime.datetime.strptime(lt.group(1), '%Y-%m-%d %H:%M').replace(tzinfo=datetime.timezone.utc).timestamp() * 1000
        prior, later, orig_ok, leader = originality(name.group(1).strip(), tick.group(1).strip(), mint.group(1), launch_ms, chain)
    has_links = bool(re.search(r'^• (X / Twitter|Website) \(project-supplied', b, re.M))
    mcap_m = re.search(r'CURRENT MARKET CAP: \S+ (\$[\d.]+[KMB]?)', b)
    if leader and mcap_m and leader[0] > money(mcap_m.group(1)):
        copycat = True
        b += f'\n\n⚠️ COPYCAT WARNING: an earlier {CHAIN_NAMES[chain]} token with the same name/ticker has a BIGGER market cap (${leader[0]:,.0f}): {leader[1]} — this one is probably a copy, not the real coin.'
    if not orig_ok:
        b += '\n\nORIGINALITY: ❔ UNKNOWN (DexScreener name/ticker search unavailable)'
    elif prior == 0:
        b += f'\n\nORIGINALITY: 💡 No earlier token with this name or ticker found on DexScreener (any chain). Copies launched after it: {later}{"+" if later >= 29 else ""}. (Search shows max 30 results; this is not proof the idea was never done.)'
    else:
        b += f'\n\nORIGINALITY: {prior}{"+" if prior >= 29 else ""} earlier token(s) with the same name or ticker on DexScreener (any chain) — not a new idea.'
    ok = s >= min_score and sec and sec.group(1) != 'REJECT' and verdict and 'AVOID' not in verdict.group(1)
    if ok and mint.group(1) not in already:
        (out / fn('', mint.group(1))).write_text(finish(b, mint.group(1), chain))
        with sent.open('a') as f: f.write(mint.group(1) + '\n')
        new += 1
        continue
    # EARLY NARRATIVE WATCH: young coin, early-stage narrative, all security checks PASS,
    # score in the 60+ band (never a REJECT-classified score), not from a mass launcher.
    age = re.search(r'LAUNCH TIME: .*\(([\d.]+)h ago\)', b)
    stage = re.search(r'NARRATIVE STAGE: (BRAND NEW|EARLY EMERGING|GAINING MOMENTUM)', b)
    launches = re.search(r'creator has launched (\d+) tokens', b)
    early = (not copycat and s >= EARLY_MIN and sec and sec.group(1) == 'PASS' and 'REJECT' not in sc.group(0)
             and age and float(age.group(1)) <= EARLY_MAX_AGE and stage
             and not (launches and int(launches.group(1)) >= 50))
    legacy = __import__('os').environ.get('LEGACY_CALLS') == '1'
    early = early and legacy
    key = 'early:' + mint.group(1)
    if early and key not in already and mint.group(1) not in already:
        (out / fn('early-', mint.group(1))).write_text(finish(b, mint.group(1), chain))
        with sent.open('a') as f: f.write(key + '\n')
        early_new += 1
        continue
    # MOMENTUM WATCH: a coin exploding right now regardless of score. Security must be PASS.
    # Not a buy signal; sent once per coin.
    hold = re.search(r'holders \+([\d.]+)% in 1h', b)
    price = re.search(r'price \+([\d.]+)% 1h', b)
    vol = re.search(r'1H VOLUME: \S+ (\$[\d.]+[KMB]?)', b)
    liq = re.search(r'^LIQUIDITY: \S+ (\$[\d.]+[KMB]?)', b, re.M)
    mom = (not copycat and sec and sec.group(1) == 'PASS' and hold and float(hold.group(1)) >= 30
           and price and float(price.group(1)) >= 30 and vol and money(vol.group(1)) >= 100e3
           and liq and money(liq.group(1)) >= 30e3
           # Never for a serial launcher (50-4,999 tokens; 5,000+ is treated as a launchpad's shared deployer).
           and not (launches and 50 <= int(launches.group(1)) < 5_000)
           # Lesson from MOONCAT (11 Dec): the coin that ran had a project X/website link; the copy had none.
           and has_links)
    # NEW NARRATIVE CALL: an idea not seen before (no earlier same name/ticker on DexScreener),
    # young, narrative not crowded, all security checks PASS. A watch call, not a buy signal.
    crowded = re.search(r'NARRATIVE STAGE: (OVERCROWDED|MAINSTREAM ATTENTION|LOSING MOMENTUM)', b)
    serial = launches and 50 <= int(launches.group(1)) < 5_000
    fresh = (not copycat and orig_ok and prior == 0 and sec and sec.group(1) == 'PASS' and s >= FRESH_MIN
             and lt and float(lt.group(2)) <= 24 and not crowded and not serial)
    if orig_ok and prior == 0: fresh_best.append(f"{tick.group(1).strip()} {s}")
    fresh = fresh and legacy; mom = mom and legacy
    fkey = 'fresh:' + mint.group(1)
    if fresh and weather == 'STORM' and fkey not in already and mint.group(1) not in already:
        held += 1; fresh = False  # not recorded as sent: it can still be called once the market calms
    if fresh and fkey not in already and mint.group(1) not in already:
        (out / fn('fresh-', mint.group(1))).write_text(finish(b, mint.group(1), chain))
        with sent.open('a') as f: f.write(fkey + '\n')
        fresh_new += 1
        continue
    # WATCH (user choice, 19 Dec): security gate PASS and score 50+. Watch only, never a buy signal; once per coin.
    serial_w = launches and 50 <= int(launches.group(1)) < 5_000
    wkey = 'watch:' + mint.group(1)
    watch = (not copycat and sec and sec.group(1) == 'PASS' and s >= (WATCH_MIN if chain == 'solana' else WATCH_MIN_EVM)
             and 'ANTI-FOMO:' not in b and 'DANGER SIGNS: ⛔' not in b and not serial_w)
    if watch and weather == 'STORM' and wkey not in already and mint.group(1) not in already:
        held += 1; watch = False  # not recorded: can still be sent once the market calms
    if watch and wkey not in already and mint.group(1) not in already:
        (out / fn('watch-', mint.group(1))).write_text(short_watch(b, mint.group(1), chain))
        with sent.open('a') as f: f.write(wkey + '\n')
        watch_new += 1
        continue
    mkey = 'momentum:' + mint.group(1)
    if mom and weather == 'STORM' and mkey not in already and mint.group(1) not in already:
        held += 1; mom = False
    if mom and mkey not in already and mint.group(1) not in already:
        (out / fn('momentum-', mint.group(1))).write_text(finish(b, mint.group(1), chain))
        with sent.open('a') as f: f.write(mkey + '\n')
        mom_new += 1
rows.sort(reverse=True)
top = ', '.join(f'{t} {s}' for s, t in rows[:5]) or 'none'
outc = re.search(r'^Outcome tracking: .*$', text, re.M)
wg = re.search(r'^Wallet grading: .*proven: (.*)$', text, re.M)
evm = ' · '.join(f"{c} {n} seen/{a} analysed" for c, n, a in re.findall(r'^EVM discovery (\w+): (\d+) tokens seen, \d+ filtered out, (\d+) candidates', text, re.M)) + \
      ''.join(f" · {c} FAILED" for c in re.findall(r'^EVM discovery (\w+): FAILED', text, re.M))
# Coins fully analysed but bookkeeping (outcomes, wallet grading) unfinished: the scan still counts and messages go out.
late = ''
if code != '0' and re.search(r'^Coin analysis: complete$', text, re.M):
    late, code = f' | bookkeeping unfinished ({code})', '0'
print(f"exit={code}{late} | {outc.group(0) if outc else 'Outcome tracking: not run'} | wallets proven: {wg.group(1) if wg else 'not run'} | weather={weather}{f' (held back {held})' if held else ''} | {seen.group(0) if seen else 'Discovery: no output'} | Base/BNB: {evm or 'not run'} | analysed={len(rows)} | best: {top} | NEW ALERTS={new} | WATCH={watch_new} | EARLY WATCH={early_new} | MOMENTUM={mom_new} | NEW NARRATIVE={fresh_new} | original ideas seen: {', '.join(fresh_best) or 'none'}")
PY

if [ "${CI:-}" = "true" ]; then
  sort "$SENT.before" > "$SENT.a"; sort "$SENT" > "$SENT.b"
  comm -13 "$SENT.a" "$SENT.b" | while read -r k; do
    [ -n "$k" ] && psql "$DATABASE_URL" -qAtc "insert into sent_alert_keys(key) values ('${k//\'/}') on conflict do nothing"
  done
fi
