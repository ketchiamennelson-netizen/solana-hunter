"""What did earlier coins that this system scored actually do? (read-only analysis of its own logged outcomes)

Prints aggregate statistics only: no trades, no wallets, no coin names (the repository's logs are public).
Usage: python3 scripts/learn.py        (needs DATABASE_URL)

Result per coin, from its FIRST score: 'up' = 24h price above entry, '2x' = highest price seen at any check at least
twice the entry, 'dead' = pool gone or under $500. Prices are only sampled at checks, so '2x' is a floor. Coins are split
into an older and a newer half by date: a signal only counts as real if it points the same way in both halves.
"""
import json, math, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ops import sql

Q = """
WITH f AS (
  SELECT DISTINCT ON (s.mint) s.mint, s.total, s.on_chain, s.smart_money, s.narrative, s.volume_accel, s.liquidity, s.holders, s.technical,
         s.security_classification sec, s.created_at, s.explanation->>'antiFomo' fomo
  FROM opportunity_scores s WHERE s.score_version=2 ORDER BY s.mint, s.created_at)
SELECT row_to_json(x) FROM (
  SELECT f.*, h.chain, h.entry_mcap mcap, h.entry_liquidity liq, h.ret_1h, h.ret_6h, h.ret_24h, h.exec_ret_24h, h.rugged,
         h.peak_price / NULLIF(h.entry_price,0) AS peak, extract(epoch FROM h.recorded_at) t,
         extract(epoch FROM h.recorded_at - k.launched_at)/3600 age, extract(epoch FROM h.rugged_at-h.recorded_at)/3600 rug_h,
         n.volume_1h vol1h, n.volume_24h vol24h, n.buys_1h buys, n.sells_1h sells, n.price_change_1h ch1, n.price_change_24h ch24,
         n.holder_count hc, n.holder_change_1h hch, n.organic_volume_ratio_1h organic, n.net_buyers_1h netb, n.organic_score oscore,
         r.top10_pct top10, r.dev_pct dev, r.insider_pct insider, r.lp_locked_pct lp, (k.twitter_url IS NOT NULL) hasx
  FROM f JOIN historical_performance h USING (mint) JOIN tokens k USING (mint)
  LEFT JOIN LATERAL (SELECT * FROM token_snapshots z WHERE z.mint=f.mint AND z.taken_at <= f.created_at ORDER BY taken_at DESC LIMIT 1) n ON true
  LEFT JOIN LATERAL (SELECT * FROM security_reports z WHERE z.mint=f.mint ORDER BY abs(extract(epoch FROM z.created_at-f.created_at)) LIMIT 1) r ON true
  WHERE h.score_version=2 AND h.entry_price > 0 AND h.recorded_at < now() - interval '25 hours') x
"""


def med(v):
    v = sorted(v)
    return v[len(v) // 2] if v else float('nan')


def stats(rows):
    m = [r for r in rows if r['ret_24h'] is not None or r['rugged']]
    ret = [r['ret_24h'] if r['ret_24h'] is not None else -100 for r in m]
    n = len(rows) or 1
    x2 = [r for r in rows if (r['peak'] or 0) >= 2]
    return (f"n={len(rows):5d} measured24h={len(m):5d} up={100*sum(x > 0 for x in ret)/(len(ret) or 1):5.1f}% med24h={med(ret):+6.0f}% "
            f"2x={100*len(x2)/n:5.1f}% 5x={100*sum((r['peak'] or 0) >= 5 for r in rows)/n:4.1f}% dead={100*sum(bool(r['rugged']) for r in rows)/n:5.1f}%")


def auc(rows, key, label):
    """Chance that a random hit has a higher value than a random miss (0.5 = no information), with its standard error."""
    p = [r[key] for r in rows if r.get(key) is not None and label(r)]
    q = [r[key] for r in rows if r.get(key) is not None and not label(r)]
    if len(p) < 15 or len(q) < 15:
        return None
    allv = sorted([(v, 1) for v in p] + [(v, 0) for v in q])
    rank, i = 0.0, 0
    while i < len(allv):
        j = i
        while j < len(allv) and allv[j][0] == allv[i][0]:
            j += 1
        rank += (i + j + 1) / 2 * sum(l for _, l in allv[i:j])
        i = j
    a = (rank - len(p) * (len(p) + 1) / 2) / (len(p) * len(q))
    return a, 0.5 / math.sqrt(min(len(p), len(q))) * 1.15, len(p), len(q)


FEATURES = ['total', 'on_chain', 'smart_money', 'narrative', 'volume_accel', 'liquidity', 'holders', 'technical', 'mcap', 'liq', 'liq_mcap',
            'age', 'vol1h', 'vol24h', 'vol_liq', 'accel', 'bs', 'ch1', 'ch24', 'hc', 'hch', 'organic', 'netb', 'oscore', 'top10', 'dev', 'insider', 'lp', 'hasx']


def main():
    rows = [json.loads(r[0]) for r in sql(Q)]
    for r in rows:
        r['liq_mcap'] = r['liq'] / r['mcap'] if r['liq'] and r['mcap'] else None
        r['vol_liq'] = r['vol1h'] / r['liq'] if r['vol1h'] is not None and r['liq'] else None
        r['accel'] = r['vol1h'] / r['vol24h'] if r['vol1h'] is not None and r['vol24h'] else None
        r['bs'] = r['buys'] / max(1, r['sells']) if r['buys'] is not None and r['sells'] is not None else None
        r['hasx'] = int(r['hasx'])
    rows.sort(key=lambda r: r['t'])
    if not rows:
        print('no finished outcomes yet'); return
    print(f'{len(rows)} coins, {(rows[-1]["t"]-rows[0]["t"])/86400:.1f} days')
    for c in ('solana', 'base', 'bsc'):
        for g in ('PASS', 'WARNING', 'REJECT'):
            print(f'{c:7s}{g:8s}', stats([r for r in rows if r['chain'] == c and r['sec'] == g]))
    sol = [r for r in rows if r['chain'] == 'solana' and r['sec'] != 'REJECT']
    print('\nSolana, not rejected, by score')
    for lo in range(0, 80, 10):
        s = [r for r in sol if lo <= r['total'] < lo + 10]
        if s: print(f'{lo:3d}-{lo+9:3d}', stats(s))
    print('anti-FOMO flagged ', stats([r for r in sol if r['fomo']]))
    print('not flagged       ', stats([r for r in sol if not r['fomo']]))
    for name, group in (('Solana not rejected', sol), ('Base+BNB not rejected', [r for r in rows if r['chain'] != 'solana' and r['sec'] != 'REJECT'])):
        h = len(group) // 2
        print(f'\n{name}: AUC older half / newer half (0.50 = no information)')
        for tgt, fn in (('2x', lambda r: (r['peak'] or 0) >= 2), ('dead', lambda r: bool(r['rugged']))):
            print(f'target {tgt}')
            for k in FEATURES:
                a, b = auc(group[:h], k, fn), auc(group[h:], k, fn)
                if a and b:
                    same = (a[0] - .5) * (b[0] - .5) > 0 and min(abs(a[0] - .5) / a[1], abs(b[0] - .5) / b[1]) > 1.5
                    print(f'  {k:13s} {a[0]:.2f} / {b[0]:.2f}  ±{a[1]:.2f}/{b[1]:.2f} hits {a[2]}/{b[2]} {"<<<" if same else ""}')
        print('quartiles')
        for k in FEATURES:
            v = sorted(r[k] for r in group if r.get(k) is not None)
            if len(v) < 200 or v[0] == v[-1]: continue
            cuts = [v[len(v) * i // 4] for i in (1, 2, 3)]
            for i, (lo, hi) in enumerate(zip([-1e30] + cuts, cuts + [1e30])):
                s = [r for r in group if r.get(k) is not None and lo <= r[k] < hi]
                if s: print(f'  {k:13s} {"<" + format(hi, ".4g") if hi < 1e29 else ">=" + format(lo, ".4g"):12s}', stats(s))
    # Do the danger signs hold up on coins they were not picked from? Cut-offs come from the older half only.
    h = len(sol) // 2
    old, new = sol[:h], sol[h:]
    def cut(k, q):
        v = sorted(r[k] for r in old if r.get(k) is not None)
        return v[int(len(v) * q)] if v else 0
    C = {'age': cut('age', .5), 'liq_mcap': cut('liq_mcap', .75), 'top10': cut('top10', .25), 'organic': cut('organic', .25)}
    print('\nSolana danger signs, cut-offs from the older half:', {k: round(v, 4) for k, v in C.items()})
    def flags(r):
        lo = lambda k: r.get(k) is not None and r[k] < C[k]
        return lo('age') + lo('top10') + lo('organic') + (r.get('liq_mcap') is not None and r['liq_mcap'] >= C['liq_mcap'])
    def line(rows):
        d = [r for r in rows if r['rugged'] and r['rug_h'] is not None and r['rug_h'] <= 26]
        ex = [r['exec_ret_24h'] if r['exec_ret_24h'] is not None else -100 for r in rows if r['ret_24h'] is not None or r['rugged']]
        return stats(rows) + f" dead<=26h={100*len(d)/(len(rows) or 1):5.1f}% mean_after_costs={sum(ex)/(len(ex) or 1):+.0f}% (without best 1%: {sum(sorted(ex)[:int(len(ex)*.99)])/(int(len(ex)*.99) or 1):+.0f}%)"
    for name, part in (('older', old), ('newer', new)):
        print(f'{name} all  ', line(part))
        for n in range(5):
            s = [r for r in part if flags(r) == n]
            if s: print(f'{name} {n} signs', line(s))
        print(f'{name} PASS+0', line([r for r in part if flags(r) == 0 and r['sec'] == 'PASS']))
    k = [r[0] for r in sql("SELECT replace(key,'watch:','') FROM sent_alert_keys WHERE key LIKE 'watch:%'")]
    print('WATCH messages recorded:', len(k), '|', stats([r for r in rows if r['mint'] in k]))
    print('highest score ever (v2):', sql("SELECT max(total), count(DISTINCT mint) FILTER (WHERE total>=50) FROM opportunity_scores WHERE score_version=2")[0])
    print('\nmeasured on time: ' + ', '.join(f"{c} {100*sum(r['ret_'+c] is not None for r in rows)/len(rows):.0f}%" for c in ('1h', '6h', '24h')))


main()
