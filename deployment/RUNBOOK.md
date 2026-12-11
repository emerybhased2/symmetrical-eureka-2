# Operations runbook
* **Deploy**: `cp .env.example .env`, set `SERVICE_KEY`, `DOMAIN`, `PUBLIC_WS_URL=wss://<domain>/ws`, then `docker compose --profile https up -d --build`.
* **Add a region**: copy the `game-local` service, set `REGION`, `PUBLIC_WS_URL`, `SERVER_ID`; it self-registers with the master every 5s and is dropped after 15s of silence.
* **Health/monitoring**: `GET /health` (all services), `GET /metrics` on game servers (players, entities, tick_ms — alert if tick_ms > 25). Logs go to stdout (`docker compose logs -f`).
* **Backups**: `backup` service writes `data/backups/accounts-*.sqlite` daily (14 kept). Restore: stop `account`, copy a backup over `accounts.sqlite`, start.
* **Moderation**: game server `POST /admin/kick {"id":N,"ban":true}` with `x-admin-key`; accounts: `POST /api/admin/ban` (role moderator/admin), `GET /api/admin/reports`.
  Promote a moderator: `sqlite3 data/accounts.sqlite "UPDATE accounts SET role='moderator' WHERE username='x'"`.
* **Updates**: `git pull && docker compose up -d --build` (new migrations in `database/migrations/` apply on account-server start).
