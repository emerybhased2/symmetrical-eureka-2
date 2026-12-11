// Region agent: registers this game server with the master server and reports health every few seconds.
export function startRegionHeartbeat(o: { id: string; region: string; url: string; maxPlayers: number; stats: () => { players: number; tickMs: number } }) {
  const master = process.env.MASTER_URL;
  if (!master) return;
  const key = process.env.SERVICE_KEY ?? "dev-service-key";
  const beat = () => fetch(`${master}/internal/register`, {
    method: "POST", headers: { "content-type": "application/json", "x-service-key": key },
    body: JSON.stringify({ id: o.id, region: o.region, url: o.url, maxPlayers: o.maxPlayers, ...o.stats() }), signal: AbortSignal.timeout(3000),
  }).catch(e => console.warn("[region] heartbeat failed:", e.message));
  beat(); setInterval(beat, 5000);
}
