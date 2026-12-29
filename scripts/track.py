"""Follow-up messages and the weekly scorecard for coins the user was already messaged about.

Information only: never a buy or sell instruction, and nothing here trades. Each event is sent once per coin.
A source that does not answer is UNKNOWN: it never counts as a crash, and never as "still fine".
Usage: python3 scripts/track.py follow-ups | weekly [--if-due] | daily-pick [--if-due]
"""
import datetime as dt, json, os, pathlib, re, subprocess, sys, time, urllib.parse
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ops
from ops import sql, send, get_json, fmt_usd

CHAIN = {'solana': 'Solana', 'base': 'Base', 'bsc': 'BNB Chain'}
DEAD_LIQ = 500


def ensure():
    ops.ensure_tables()
    subprocess.run(['psql', ops.DB, '-qX', '-v', 'ON_ERROR_STOP=1', '-f', os.path.join(ops.ROOT, 'migrations', '007_followups.sql')],
                   check=True, capture_output=True)


def market(chain, mint):
    """(price, liquidity) from the deepest pool; 'none' if DexScreener answered with no pool; None if it did not answer."""
    try:
        ps = [p for p in get_json(f'https://api.dexscreener.com/tokens/v1/{chain}/{mint}')
              if (p.get('baseToken') or {}).get('address', '').lower() == mint.lower() and p.get('priceUsd')]
    except Exception:
        return None
    if not ps:
        return 'none'
    p = max(ps, key=lambda x: (x.get('liquidity') or {}).get('usd') or 0)
    liq = [(x.get('liquidity') or {}).get('usd') for x in ps]
    return float(p['priceUsd']), (sum(v for v in liq if v is not None) if any(v is not None for v in liq) else None)


def dangers(chain, mint):
    """Serious safety findings now, or None when the check did not answer."""
    try:
        if chain == 'solana':
            r = get_json(f'https://api.rugcheck.xyz/v1/tokens/{mint}/report')
            if not isinstance(r.get('risks'), list) and r.get('risks', 0) is not None:
                return None
            out = [str(x.get('name'))[:80] for x in r.get('risks') or [] if x.get('level') == 'danger']
            return sorted(set(out + (['RugCheck marks it as rugged'] if r.get('rugged') else [])))
        r = get_json(f'https://api.honeypot.is/v2/IsHoneypot?address={mint}&chainID={8453 if chain == "base" else 56}')
        if not r.get('simulationSuccess') or 'honeypotResult' not in r:
            return None
        out = ['a test sell failed: holders may not be able to sell'] if r['honeypotResult'].get('isHoneypot') else []
        if ((r.get('simulationResult') or {}).get('sellTax') or 0) >= 15:
            out.append('sell tax is now 15% or more')
        return out
    except Exception:
        return None


def events(price0, liq0, price, liq, empty):
    """Pure: which events apply. price/liq None = not measured this time."""
    out = []
    if empty >= 2 or (liq is not None and liq < DEAD_LIQ):
        return ['dead']
    if price0 and price is not None:
        m = price / price0
        if m >= 5: out.append('up5')
        elif m >= 2: out.append('up2')
        if m <= 0.5: out.append('down50')
    if liq0 and liq is not None and liq <= liq0 * 0.5:
        out.append('liq50')
    return out


TEXT = {'up5': '📈 The price is 5x or more what it was when I messaged you.', 'up2': '📈 The price has doubled since I messaged you.',
        'down50': '📉 The price has fallen by half or more since I messaged you.',
        'liq50': '💧 Half or more of the liquidity is gone. Selling gets harder and moves the price more.',
        'dead': '💀 The trading pool is gone or nearly empty. This coin looks dead.'}


def register():
    unsent = {f.stem.split('-')[-1] for f in pathlib.Path('alerts-to-send').glob('*.txt')}
    for mint, chain, sym in sql("""SELECT k.mint, t.chain, left(regexp_replace(coalesce(t.symbol,'?'), '[[:cntrl:]]', '', 'g'), 20)
          FROM (SELECT regexp_replace(key,'^(watch|daily):','') mint, min(sent_at) at FROM sent_alert_keys WHERE key NOT LIKE '%:%' OR key LIKE 'watch:%' OR key LIKE 'daily:%' GROUP BY 1) k
          JOIN tokens t ON t.mint=k.mint LEFT JOIN sent_coins s ON s.mint=k.mint WHERE s.mint IS NULL AND k.at > now() - interval '45 minutes'"""):
        m = market(chain, mint)
        if mint in unsent or not isinstance(m, tuple):
            continue  # tried again next scan; after 45 minutes the starting price stays UNKNOWN
        d = dangers(chain, mint)
        sql("""INSERT INTO sent_coins (mint, chain, symbol, sent_at, price, liquidity, max_multiple, dangers, last_safety_at)
               VALUES (:'m', :'c', :'s', now(), :'p'::numeric, NULLIF(:'l','')::numeric, 1, NULLIF(:'d',''), now()) ON CONFLICT DO NOTHING""",
            m=mint, c=chain, s=sym, p=m[0], l=m[1], d=json.dumps(d) if d is not None else None)


def follow_ups(paused):
    ensure()
    register()
    rows = sql("""SELECT mint, chain, symbol, price, coalesce(liquidity::text,''), empty_checks, coalesce(dangers,''),
          extract(epoch FROM now()-sent_at)/3600, (last_safety_at < now() - interval '1 hour')::text
        FROM sent_coins WHERE sent_at > now() - interval '7 days 6 hours'
          AND NOT EXISTS (SELECT 1 FROM sent_coin_events e WHERE e.mint=sent_coins.mint AND e.event='dead')""")
    sent = 0
    for mint, chain, sym, p0, l0, empty, known, hours, safety_due in rows:
        p0, l0, hours = float(p0), float(l0) if l0 else None, float(hours)
        m = market(chain, mint)
        if m is None:
            continue
        price, liq = m if isinstance(m, tuple) else (None, None)
        empty = int(empty) + 1 if m == 'none' else 0
        ev = events(p0, l0, price, liq, empty)
        ret = -100.0 if ev == ['dead'] else (price / p0 - 1) * 100 if price is not None else None
        on24, on7 = 24 <= hours <= 26, 168 <= hours <= 174
        sql("""UPDATE sent_coins SET empty_checks=:'e'::int, max_multiple=greatest(max_multiple, NULLIF(:'x','')::numeric),
               ret_24h=coalesce(ret_24h, NULLIF(:'a','')::numeric), ret_7d=coalesce(ret_7d, NULLIF(:'b','')::numeric) WHERE mint=:'m'""",
            e=empty, x=price / p0 if price is not None else None, m=mint,
            a=ret if on24 or (ev == ['dead'] and hours < 24) else None, b=ret if on7 or (ev == ['dead'] and hours < 168) else None)
        lines = [TEXT[e] for e in ev]
        new_known = None
        if safety_due == 'true' and ev != ['dead']:
            d = dangers(chain, mint)
            if d is not None:
                if known:
                    for x in [x for x in d if x not in json.loads(known)]:
                        ev.append('safety:' + x); lines.append(f'⛔ New safety warning: {x}.')
                new_known = json.dumps(sorted(set(d) | set(json.loads(known) if known else [])))
        done = {r[0] for r in sql("SELECT event FROM sent_coin_events WHERE mint=:'m'", m=mint)}
        if 'up5' in done: done.add('up2')
        fresh = [(e, l) for e, l in zip(ev, lines) if e not in done]
        if fresh and not paused:
            now = f'{price / p0:.2f}x the price when I messaged you' if price is not None else 'UNKNOWN'
            send(f'🔔 UPDATE: {sym} ({CHAIN[chain]})\n\n' + '\n'.join(l for _, l in fresh) +
                 f'\n\nPrice now: {now}\nLiquidity: {fmt_usd(l0)} then, {fmt_usd(liq)} now\nTime since message: {hours:.1f} hours\n\n'
                 f'Information only, not advice to buy or sell.\nhttps://dexscreener.com/{chain}/{mint}')
            send(mint)
            for e, _ in fresh:
                sql("INSERT INTO sent_coin_events (mint, event) VALUES (:'m', :'e') ON CONFLICT DO NOTHING", m=mint, e=e)
            sent += 1
        if new_known is not None and not (paused and fresh):
            sql("UPDATE sent_coins SET dangers=:'d', last_safety_at=now() WHERE mint=:'m'", d=new_known, m=mint)
    print(f'follow-ups: {len(rows)} coins tracked, {sent} updates sent')


def bigger_original(chain, mint, sym, mcap):
    """True if an older coin with the same ticker on this chain is bigger (this one is probably a copy); None = UNKNOWN."""
    try:
        ps = get_json('https://api.dexscreener.com/latest/dex/search?q=' + urllib.parse.quote(sym)).get('pairs') or []
    except Exception:
        return None
    born = min((p['pairCreatedAt'] for p in ps if (p.get('baseToken') or {}).get('address', '').lower() == mint.lower() and p.get('pairCreatedAt')), default=None)
    if born is None:
        return None
    return any(p.get('chainId') == chain and (p['baseToken'].get('symbol') or '').lower() == sym.lower() and p['baseToken']['address'].lower() != mint.lower()
               and (p.get('pairCreatedAt') or born) < born and (p.get('marketCap') or 0) > (mcap or 0) for p in ps if p.get('baseToken'))


def daily_pick(if_due, paused):
    """One message a day: the best coin scored in the last 24 hours. Never a security reject, a coin with strong danger
    signs, one that already ran, or one the user already heard about; re-checked live just before sending."""
    ensure()
    now = dt.datetime.now(dt.timezone.utc)
    if if_due and (paused or (now.hour, now.minute) < (16, 43)   # from about 18:43 South Africa time
                   or sql("SELECT 1 FROM daily_picks WHERE day=(now() AT TIME ZONE 'UTC')::date")):
        return
    # Base/BNB can score at most 38, so scores are compared against each chain's own WATCH bar (50 or 25).
    rows = sql("""SELECT * FROM (
            SELECT DISTINCT ON (s.mint) s.mint, t.chain, left(regexp_replace(coalesce(t.symbol,'?'), '[[:cntrl:]]', '', 'g'), 20) sym,
              left(regexp_replace(coalesce(t.name,'?'), '[[:cntrl:]]', '', 'g'), 40) name, s.total, s.security_classification sec,
              coalesce(round(extract(epoch FROM now()-t.launched_at)/3600)::text,'') age, coalesce(p.price_usd::text,'') px, coalesce(p.market_cap::text,'') mc,
              json_build_object('w', r.warnings, 'u', r.unknowns, 'd', s.explanation->'danger'->'signs')::text risks,
              s.explanation->>'antiFomo' fomo, s.explanation->'danger'->>'high' high
            FROM opportunity_scores s JOIN tokens t ON t.mint=s.mint
            LEFT JOIN LATERAL (SELECT price_usd, market_cap FROM token_snapshots z WHERE z.mint=s.mint AND z.taken_at <= s.created_at + interval '1 minute' ORDER BY taken_at DESC LIMIT 1) p ON true
            LEFT JOIN LATERAL (SELECT warnings, unknowns FROM security_reports z WHERE z.mint=s.mint ORDER BY created_at DESC LIMIT 1) r ON true
            WHERE s.score_version=2 AND s.created_at > now() - interval '24 hours' ORDER BY s.mint, s.created_at DESC) x
          WHERE sec <> 'REJECT' AND fomo IS NULL AND high = 'false'
            AND NOT EXISTS (SELECT 1 FROM sent_alert_keys k WHERE regexp_replace(k.key,'^[a-z]+:','')=x.mint)
          ORDER BY (sec='PASS') DESC, total / CASE WHEN chain='solana' THEN 50 ELSE 25 END DESC LIMIT 25""")
    for mint, chain, sym, name, total, sec, age, px, mc, risks, *_ in rows:
        k = json.loads(risks)
        n = re.search(r'creator has launched (\d+) tokens', ' '.join((k['w'] or []) + (k['u'] or [])))
        if n and 50 <= int(n.group(1)) < 5000:
            continue  # serial launcher, same rule as WATCH messages
        m = market(chain, mint)
        if not isinstance(m, tuple) or m[1] is None or m[1] < 3000:
            continue  # not measurable or hardly tradable now
        if px and float(px) and m[0] < float(px) * 0.5:
            continue  # already halved since it was scored
        if px and float(px) and m[0] > float(px) * 2:
            continue  # already ran since it was scored
        danger = dangers(chain, mint)
        if danger:
            continue
        cap = float(mc) * m[0] / float(px) if mc and px and float(px) else None
        copy = bigger_original(chain, mint, sym, cap)
        time.sleep(0.3)
        if copy:
            continue
        rl = [f'⚠️ {x}' for x in (k['d'] or []) + (k['w'] or [])] + [f'❔ {x}' for x in k['u'] or []]
        if danger is None: rl.append('❔ the safety re-check just now did not answer')
        if copy is None: rl.append('❔ could not check whether it copies an older coin')
        try:
            weather = pathlib.Path('market-weather.txt').read_text().strip()
        except OSError:
            weather = 'MARKET WEATHER: ❔ UNKNOWN'
        bar = 'WATCH needs 50, alerts need 80' if chain == 'solana' else f'the most a {CHAIN[chain]} coin can score is 38'
        send(f'🌅 BEST COIN OF TODAY: {name} ({sym}) — {CHAIN[chain]}\n\n'
             'Best of today, NOT a buy signal. It is only the highest scorer left after the bad ones were removed. '
             'In our own results most coins lost most of their value within a day.\n\n'
             f'Score: {float(total):.0f}/100 ({bar})\n'
             f'Security: {"no red flags found by these checks (not a guarantee)" if sec == "PASS" else "⚠️ WARNING, see risks"}\n'
             f'Market cap: {fmt_usd(cap)} now\nLiquidity: {fmt_usd(m[1])} now\nAge: {age + " hours" if age else "UNKNOWN"}\n\n'
             + ('Risks found:\n' + '\n'.join(rl[:8]) if rl else 'Risks found: none by these checks (not a guarantee)')
             + f'\n\n{weather}\n\nhttps://dexscreener.com/{chain}/{mint}\nThe address is in the next message.')
        send(mint)
        sql("INSERT INTO sent_alert_keys(key) VALUES ('daily:' || :'m') ON CONFLICT DO NOTHING", m=mint)
        sql("INSERT INTO daily_picks (day, mint) VALUES ((now() AT TIME ZONE 'UTC')::date, :'m') ON CONFLICT DO NOTHING", m=mint)
        register()
        print('daily pick sent')
        return
    send(f'🌅 BEST COIN OF TODAY: none. Coins that got through the first filters: {len(rows)}, but none was still fit to show when re-checked just now '
         '(crashed, already ran, a copy, unsafe or not measurable).')
    sql("INSERT INTO daily_picks (day) VALUES ((now() AT TIME ZONE 'UTC')::date) ON CONFLICT DO NOTHING")
    print('daily pick: none suitable')


def weekly(if_due, paused):
    ensure()
    now = dt.datetime.now(dt.timezone.utc)
    if if_due and (paused or now.weekday() != 6 or (now.hour, now.minute) < (6, 13)
                   or sql("SELECT 1 FROM weekly_reports WHERE day=(now() AT TIME ZONE 'UTC')::date")):
        return
    pct = lambda v: 'UNKNOWN' if v in ('', None) else f'{float(v):+.0f}%'
    L = [f'🗓 WEEKLY SCORECARD — {now:%d %b %Y}', '', 'COINS I MESSAGED YOU ABOUT (last 14 days)']
    # Coins from before follow-ups existed have no price from the message itself: their first-score price is used and marked.
    rows = sql("""SELECT k.mint, t.chain, left(regexp_replace(coalesce(t.symbol,'?'), '[[:cntrl:]]', '', 'g'), 20), to_char(k.at,'DD Mon'),
            extract(epoch FROM now()-k.at)/3600, (s.mint IS NULL)::text,
            coalesce(CASE WHEN s.mint IS NOT NULL THEN s.ret_24h ELSE coalesce(h.ret_24h, CASE WHEN h.rugged AND h.rugged_at < h.recorded_at + interval '26 hours' THEN -100 END) END::text,''),
            coalesce(CASE WHEN s.mint IS NOT NULL THEN s.ret_7d ELSE coalesce(h.ret_7d, CASE WHEN h.rugged AND h.rugged_at < h.recorded_at + interval '7 days' THEN -100 END) END::text,''),
            coalesce(CASE WHEN s.mint IS NOT NULL THEN s.max_multiple ELSE h.peak_price/NULLIF(h.entry_price,0) END::text,''), k.pick::text
          FROM (SELECT regexp_replace(key,'^(watch|daily):','') mint, min(sent_at) at, bool_and(key LIKE 'daily:%') pick FROM sent_alert_keys WHERE key NOT LIKE '%:%' OR key LIKE 'watch:%' OR key LIKE 'daily:%' GROUP BY 1) k
          JOIN tokens t ON t.mint=k.mint LEFT JOIN sent_coins s ON s.mint=k.mint LEFT JOIN historical_performance h ON h.mint=k.mint
          WHERE k.at > now() - interval '14 days' ORDER BY k.at DESC""")
    if not rows:
        L.append('• None. No coin passed every check with a high enough score.')
    old = False
    for mint, chain, sym, day, hours, legacy, r24, r7, peak, pick in rows[:15]:
        old |= legacy == 'true'
        d1 = pct(r24) if r24 or float(hours) > 26 else 'too early'
        d7 = pct(r7) if r7 or float(hours) > 174 else 'too early'
        L += [f'• {sym} ({CHAIN[chain]}, {day}{", daily pick" if pick == "true" else ""}){"*" if legacy == "true" else ""}: after 1 day {d1}, after 7 days {d7}, '
              f'highest seen {f"{float(peak):.1f}x" if peak else "UNKNOWN"}', f'   {mint}']
    if len(rows) > 15: L.append(f'• …and {len(rows) - 15} more')
    if rows:
        r = [float(x[6]) for x in rows if x[6]]
        L.append(f'• Up after 1 day: {sum(v > 0 for v in r)} of {len(r)} measured')
    if old: L.append('* measured from when the scanner first scored it; the price at the message itself was not recorded back then. '
                     'Some messages before 27 Dec may not have reached you.')
    L += ['', 'ALL COINS THE SCANNER SCORED (1 to 8 days ago, whether or not you were messaged)']
    for chain, n, up, med, x2, dead in sql("""SELECT chain, count(*), count(*) FILTER (WHERE ret_24h > 0),
              coalesce(percentile_cont(0.5) WITHIN GROUP (ORDER BY coalesce(ret_24h,-100))::text,''), count(*) FILTER (WHERE peak_price >= entry_price*2),
              count(*) FILTER (WHERE rugged) FROM historical_performance WHERE score_version=2 AND security_classification <> 'REJECT'
              AND recorded_at BETWEEN now() - interval '8 days' AND now() - interval '26 hours' AND (ret_24h IS NOT NULL OR rugged) GROUP BY 1 ORDER BY 1 DESC"""):
        k = int(n)
        L.append(f'• {CHAIN[chain]}: {k} coins, {100*int(up)/k:.0f}% up after 1 day, typical result {pct(med)}, '
                 f'{100*int(x2)/k:.0f}% doubled at some check, {100*int(dead)/k:.0f}% died')
    L += ['', 'Past results do not predict the next coin. Research only; you decide, and nothing is ever traded for you.']
    send('\n'.join(L))
    sql("INSERT INTO weekly_reports (day) VALUES ((now() AT TIME ZONE 'UTC')::date) ON CONFLICT DO NOTHING")
    print('weekly scorecard sent')


if __name__ == '__main__':
    if not ops.DB:
        raise SystemExit('DATABASE_URL not set')
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'follow-ups': follow_ups(ops.PAUSED)
    elif cmd == 'daily-pick': daily_pick('--if-due' in sys.argv, ops.PAUSED)
    elif cmd == 'weekly': weekly('--if-due' in sys.argv, ops.PAUSED)
    else: raise SystemExit(__doc__)
