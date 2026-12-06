#!/usr/bin/env bash
# Restore a backup: scripts/restore.sh backups/hunter-XXXX.dump   (stops the app first)
set -euo pipefail
FILE=${1:?usage: restore.sh <dumpfile>}
cd "$(dirname "$0")/.."
docker compose stop hunter
docker compose exec -T postgres pg_restore -U hunter -d hunter --clean --if-exists < "$FILE"
docker compose start hunter
echo "restored $FILE"
