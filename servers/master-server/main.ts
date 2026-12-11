// Master server: region registry, health, matchmaking, static client hosting, and /api reverse proxy to the account server.
import { existsSync, statSync } from "node:fs";
import { join, normalize } from "node:path";

const PORT = Number(process.env.MASTER_PORT ?? 8080);
const ACCOUNT_URL = process.env.ACCOUNT_URL ?? "";
const SERVICE_KEY = process.env.SERVICE_KEY ?? "dev-service-key";
const ROOT = new URL("../../", import.meta.url).pathname;
const STATIC = [join(ROOT, "client/public"), join(ROOT, "assets")];
const STALE_MS = 15000;

interface Reg { id: string; region: string; url: string; players: number; maxPlayers: number; tickMs: number; seen: number }
const servers = new Map<string, Reg>();
const healthy = () => [...servers.values()].filter(s => Date.now() - s.seen < STALE_MS);
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const MIME: Record<string, string> = { html: "text/html", js: "text/javascript", css: "text/css", json: "application/json", png: "image/png", jpg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml", ogg: "audio/ogg", mp3: "audio/mpeg", wav: "audio/wav", woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf" };

/** pick the least-loaded healthy server in a region (falls back to any region) */
export function pick(region: string | null) {
  const ok = healthy().filter(s => s.players < s.maxPlayers && s.tickMs < 25);
  const inRegion = region ? ok.filter(s => s.region === region) : [];
  const pool = inRegion.length ? inRegion : ok;
  return pool.sort((a, b) => a.players / a.maxPlayers - b.players / b.maxPlayers)[0] ?? null;
}

export const server = Bun.serve({
  port: PORT,
  async fetch(req, srv) {
    const url = new URL(req.url), p = url.pathname;
    if (p === "/internal/register" && req.method === "POST") {
      if (req.headers.get("x-service-key") !== SERVICE_KEY) return json({ error: "forbidden" }, 403);
      const b = await req.json() as Reg;
      if (!b.id || !/^wss?:\/\//.test(b.url)) return json({ error: "bad registration" }, 400);
      servers.set(b.id, { id: String(b.id), region: String(b.region), url: b.url, players: +b.players || 0, maxPlayers: +b.maxPlayers || 50, tickMs: +b.tickMs || 0, seen: Date.now() });
      return json({ ok: true });
    }
    if (p === "/api/servers") {
      const byRegion: Record<string, { players: number; servers: number; capacity: number }> = {};
      for (const s of healthy()) { const r = (byRegion[s.region] ??= { players: 0, servers: 0, capacity: 0 }); r.players += s.players; r.servers++; r.capacity += s.maxPlayers; }
      return json({ regions: byRegion });
    }
    if (p === "/api/matchmake") {
      const s = pick(url.searchParams.get("region"));
      return s ? json({ url: s.url, region: s.region, id: s.id }) : json({ error: "no servers available" }, 503);
    }
    if (p === "/health") return json({ ok: true, servers: healthy().length });
    if (p.startsWith("/api/")) {                                   // same-origin proxy to account server
      if (!ACCOUNT_URL) return json({ error: "accounts disabled" }, 503);
      const r = await fetch(ACCOUNT_URL + p + url.search, { method: req.method, headers: { "content-type": req.headers.get("content-type") ?? "", authorization: req.headers.get("authorization") ?? "", "x-forwarded-for": srv.requestIP(req)?.address ?? "" }, body: ["GET", "HEAD"].includes(req.method) ? undefined : await req.arrayBuffer() }).catch(() => null);
      return r ?? json({ error: "account server unavailable" }, 502);
    }
    // static files (client + fetched assets)
    let rel = normalize(decodeURIComponent(p)).replace(/^(\.\.[\/\\])+/, "");
    if (rel === "/" || rel === ".") rel = "/index.html";
    for (const root of rel.startsWith("/assets/") ? [ROOT] : STATIC) {
      const f = join(root, rel);
      if (!f.startsWith(root) || !existsSync(f) || !statSync(f).isFile()) continue;
      return new Response(Bun.file(f), { headers: { "content-type": MIME[f.split(".").pop()!] ?? "application/octet-stream", "cache-control": rel.endsWith(".html") ? "no-cache" : "public, max-age=300" } });
    }
    return new Response("not found", { status: 404 });
  },
});
console.log(`[master-server] http://localhost:${server.port}`);
