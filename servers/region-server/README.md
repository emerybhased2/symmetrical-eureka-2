Region servers are game-server processes started with `REGION=<name> MASTER_URL=...`.
`heartbeat.ts` registers them with the master server (every 5s). Master drops servers silent for >15s.
