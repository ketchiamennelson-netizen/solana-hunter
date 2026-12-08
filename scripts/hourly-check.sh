#!/usr/bin/env bash
# Hourly scan for the chat-driven setup: starts Postgres/Redis if needed, runs one
# live scan, and writes any report scoring >= MIN_SCORE (not REJECT, not AVOID)
# that has not been sent before to alerts-to-send/*.txt. Prints a one-line summary.
set -u
cd "$(dirname "$0")/.."
MIN_SCORE="${MIN_SCORE:-75}"
OUT=alerts-to-send; SENT=sent-alerts.txt; LOG=last-scan.txt
mkdir -p "$OUT"; touch "$SENT"; rm -f "$OUT"/*.txt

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
[ -d node_modules ] || npm ci --silent >/dev/null 2>&1

NODE_USE_ENV_PROXY=1 SCAN_LIMIT="${SCAN_LIMIT:-10}" timeout 560 npm run -s scan:once > "$LOG" 2>&1
code=$?

python3 -I - "$LOG" "$OUT" "$SENT" "$MIN_SCORE" "$code" <<'PY'
import re, sys, pathlib
log, out, sent, min_score, code = sys.argv[1], pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
text = open(log, encoding='utf-8', errors='replace').read()
seen = re.search(r'^Discovery: .*$', text, re.M)
blocks = re.split(r'^={80}$', text, flags=re.M)[1:]
already = set(sent.read_text().split())
rows, new, early_new = [], 0, 0
EARLY_MIN, EARLY_MAX_AGE = 60, 12.0
for b in blocks:
    b = '\n'.join(l for l in b.splitlines() if not l.startswith('{"level"')).strip()
    sc = re.search(r'OPPORTUNITY SCORE: (\d+)/100.*', b); mint = re.search(r'MINT ADDRESS: (\S+)', b)
    tick = re.search(r'TICKER: (.*)', b); sec = re.search(r'SECURITY CLASSIFICATION: \S+ (\w+)', b)
    verdict = re.search(r'FINAL VERDICT: (.*)', b)
    if not (sc and mint): continue
    s = int(sc.group(1)); rows.append((s, tick.group(1).strip() if tick else '?'))
    ok = s >= min_score and sec and sec.group(1) != 'REJECT' and verdict and 'AVOID' not in verdict.group(1)
    if ok and mint.group(1) not in already:
        (out / f'{mint.group(1)}.txt').write_text(b + '\n')
        with sent.open('a') as f: f.write(mint.group(1) + '\n')
        new += 1
        continue
    # EARLY NARRATIVE WATCH: young coin, early-stage narrative, all security checks PASS,
    # score in the 60+ band (never a REJECT-classified score), not from a mass launcher.
    age = re.search(r'LAUNCH TIME: .*\(([\d.]+)h ago\)', b)
    stage = re.search(r'NARRATIVE STAGE: (BRAND NEW|EARLY EMERGING|GAINING MOMENTUM)', b)
    launches = re.search(r'creator has launched (\d+) tokens', b)
    early = (s >= EARLY_MIN and sec and sec.group(1) == 'PASS' and 'REJECT' not in sc.group(0)
             and age and float(age.group(1)) <= EARLY_MAX_AGE and stage
             and not (launches and int(launches.group(1)) >= 50))
    key = 'early:' + mint.group(1)
    if early and key not in already and mint.group(1) not in already:
        (out / f'early-{mint.group(1)}.txt').write_text(b + '\n')
        with sent.open('a') as f: f.write(key + '\n')
        early_new += 1
rows.sort(reverse=True)
top = ', '.join(f'{t} {s}' for s, t in rows[:5]) or 'none'
print(f"exit={code} | {seen.group(0) if seen else 'Discovery: no output'} | analysed={len(rows)} | best: {top} | NEW ALERTS={new} | EARLY WATCH={early_new}")
PY
