#!/usr/bin/env bash
# GitHub Actions skips most */15 scheduled runs on free accounts (13 of ~380 ran in 4 days), so one job stays up
# and scans every 15 minutes for up to ~5.5 hours; the next scheduled run (queued behind it) takes over.
# Research only: nothing here buys, sells, swaps or signs anything.
set -u
START=$(date +%s)
MAX_SECONDS=${LOOP_SECONDS:-19800}   # 5.5h, inside the 6h job limit
INTERVAL=900
FAILS=0
while :; do
  T0=$(date +%s)
  # The summary line contains coin names anyone can choose: it is only ever used as data, never as code.
  LINE=$(bash scripts/hourly-check.sh 2>&1 | grep '^exit=' || true)
  printf '%s\n' "$LINE"
  printf '%s\n' "$LINE" >> "$GITHUB_STEP_SUMMARY"
  python3 scripts/ops.py record-run "$LINE" || echo "could not record run"
  # Coins already reported in full are recorded as sent, so their messages go out even if the scan then failed.
  if [ "${PAUSED:-}" = "true" ]; then
    echo "stop switch on: alerts not sent"; mkdir -p alerts-sent; mv alerts-to-send/*.txt alerts-sent/ 2>/dev/null || true
  else
    python3 scripts/send-alerts.py || echo "alert send failed"
  fi
  case "$LINE" in
    exit=0*) FAILS=0 ;;
    *) FAILS=$((FAILS + 1))
       # One warning per outage, not one every 15 minutes.
       [ "$FAILS" -eq 1 ] && python3 scripts/send-alerts.py --warn "scan failed or produced no summary at $(date -u '+%H:%M UTC'). Check the GitHub Actions log." || true ;;
  esac
  python3 scripts/track.py follow-ups || echo "follow-ups failed"
  python3 scripts/track.py daily-pick --if-due || echo "daily pick failed"
  python3 scripts/track.py weekly --if-due || echo "weekly scorecard failed"
  python3 scripts/ops.py daily-report --if-due || echo "daily report failed"
  NOW=$(date +%s)
  [ $((NOW - START + INTERVAL)) -ge "$MAX_SECONDS" ] && break
  SLEEP=$((INTERVAL - (NOW - T0)))
  [ "$SLEEP" -gt 0 ] && sleep "$SLEEP"
done
echo "loop finished after $(( ($(date +%s) - START) / 60 )) minutes"
