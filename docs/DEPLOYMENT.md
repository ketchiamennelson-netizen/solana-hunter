# Deployment, operations & recovery

The app runs as one long-lived process (`node dist/src/index.js all`), which hosts the BullMQ workers, the Telegram bot (long polling, so no public URL is needed) and the dashboard. For scale you can split it into `worker`, `bot` and `dashboard` processes that share the same Postgres and Redis. Run **only one** `bot` process, because Telegram allows a single poller.

Migrations run automatically on every start and are idempotent. `npm run migrate:prod` runs them by hand.

## Option A: VPS with Docker (recommended, cheapest, full control)

1. Ubuntu 22.04+ VPS (1 vCPU / 2 GB RAM is enough). Install Docker: `curl -fsSL https://get.docker.com | sh`.
2. `git clone <your repo> /opt/solana-100x-hunter && cd /opt/solana-100x-hunter`
3. `cp .env.example .env`, then fill in the Telegram, Helius, X and Anthropic values and set a strong `POSTGRES_PASSWORD` and `DASHBOARD_TOKEN`. Leave `DATABASE_URL`/`REDIS_URL`; compose overrides them.
4. `./scripts/deploy-vps.sh`
5. Send `/start` to your bot on Telegram.
6. Dashboard (bound to localhost for safety): `ssh -L 8080:localhost:8080 you@vps`, then open `http://localhost:8080/?token=<DASHBOARD_TOKEN>`.

Updates: `git pull && ./scripts/deploy-vps.sh`. Logs: `docker compose logs -f hunter`.

## Option B: Railway

1. New project → Deploy from GitHub repo (it uses `railway.json` and the Dockerfile).
2. Add the **PostgreSQL** and **Redis** plugins. Set `DATABASE_URL=${{Postgres.DATABASE_URL}}` and `REDIS_URL=${{Redis.REDIS_URL}}` on the service.
3. Add the remaining variables from `.env.example`. Railway restarts the service automatically on failure.

## Option C: Render

New → Blueprint → select the repo (it uses `render.yaml`), then fill in the secret values marked `sync: false`. The key-value store must use `noeviction` (already set) because BullMQ needs it.

## Logging & error reporting

* Structured JSON logs (pino). API keys, bot tokens and bearer tokens are redacted from logs and error messages.
* `provider_health` records success/failure counts, latency and the last error for each data source. A circuit breaker pauses a failing provider for 60 seconds, so one outage cannot stall the system.
* `worker_heartbeats` records processed/failed counts and the last error for each worker. The dashboard shows both.
* `/healthz` checks the database for platform health checks.

## Backups

* `scripts/backup.sh` writes a compressed `pg_dump` to `backups/` and keeps 14 days. Add to cron: `15 3 * * * /opt/solana-100x-hunter/scripts/backup.sh >> /var/log/hunter-backup.log 2>&1`
* Copy `backups/` off the server (e.g. `rclone` to S3/B2). A backup on the same disk does not protect you from losing that disk.
* Railway and Render take managed Postgres backups. Check the retention of your plan.

## Restart & recovery

| Situation | What happens / what to do |
|---|---|
| Process crash | Docker `restart: unless-stopped`, Railway `ALWAYS` and Render restart it. In-flight jobs are retried by BullMQ (4 attempts, exponential backoff). |
| Provider outage / rate limit | Requests retry with backoff and honour `retry-after`. After repeated failures the circuit opens and data is marked UNKNOWN, and security then cannot be PASS. Other providers carry on. |
| Redis loss | Only queue state is lost. Schedulers are recreated on start and all history lives in Postgres. |
| Postgres loss | Restore with `scripts/restore.sh backups/<file>.dump`. |
| Stop alerts quickly | `/settings set alertsPaused true` |
| Graceful stop | SIGTERM closes workers, the bot and the DB pool. |

## Security checklist

* `.env` is git-ignored. Never commit it; rotate any key that is ever exposed.
* Postgres and Redis are not exposed publicly in the compose file. Use TLS (`?sslmode=require`) for managed databases.
* The dashboard requires `DASHBOARD_TOKEN` and should stay behind localhost or an SSH tunnel.
* The bot ignores every Telegram user except `TELEGRAM_ALLOWED_USER_ID`.
* There is no signing code, no wallet key handling and no trade execution in this codebase.
