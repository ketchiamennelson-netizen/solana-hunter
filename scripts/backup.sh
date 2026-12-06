#!/usr/bin/env bash
# Nightly Postgres backup with 14-day retention. Cron: 15 3 * * * /opt/solana-100x-hunter/scripts/backup.sh
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
if docker compose ps postgres >/dev/null 2>&1; then
  docker compose exec -T postgres pg_dump -U hunter -Fc hunter > "backups/hunter-$STAMP.dump"
else
  pg_dump -Fc "${DATABASE_URL:?DATABASE_URL required}" > "backups/hunter-$STAMP.dump"
fi
find backups -name 'hunter-*.dump' -mtime +14 -delete
echo "backup written: backups/hunter-$STAMP.dump"
