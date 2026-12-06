#!/usr/bin/env bash
# First-time / update deploy on an Ubuntu VPS with Docker installed. Run from the repo directory.
set -euo pipefail
[ -f .env ] || { echo "Create .env from .env.example first (and set POSTGRES_PASSWORD)"; exit 1; }
grep -q '^POSTGRES_PASSWORD=.\+' .env || { echo "Set POSTGRES_PASSWORD in .env"; exit 1; }
git pull --ff-only || true
docker compose up -d --build
docker compose ps
echo "Logs: docker compose logs -f hunter"
