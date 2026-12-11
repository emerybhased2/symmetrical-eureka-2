// Game server process: WebSocket transport, auth, rate limiting, anti-cheat strikes, admin API, region heartbeat.
import { readFileSync } from "node:fs";
import { Game, type Session } from "./game";
import { loadAnimalDB } from "../../shared/configurations/animals";
import { CFG } from "../../shared/configurations/game";
import * as P from "../../shared/protocols/protocol";
import { ProtocolError } from "../../shared/serialization/binary";
import { startRegionHeartbeat } from "../region-server/heartbeat";

const PORT = Number(process.env.GAME_PORT ?? 9001);
const REGION = process.env.REGION ?? "local";
const SERVER_ID = process.env.SERVER_ID ?? `${REGION}-${PORT}`;
const PUBLIC_WS = process.env.PUBLIC_WS_URL ?? `ws://localhost:${PORT}/ws`;
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS ?? 80);
const ACCOUNT_URL = process.env.ACCOUNT_URL ?? "";
const SERVICE_KEY = process.env.SERVICE_KEY ?? "dev-service-key";
const ADMIN_KEY = process.env.ADMIN_KEY ?? "";
const MAX_MSG_PER_SEC = 90;
const MAX_STRIKES = 6;

const db = loadAnimalDB(JSON.parse(readFileSync(new URL("../../shared/configurations/animals.json", import.meta.url), "utf8")));
const seed = Number(process.env.WORLD_SEED ?? 1337);
const game = new Game(db, seed);
const bans = new Set<string>();

type WS = import("bun").ServerWebSocket<Session>;
const sockets = new Map<Session, WS>();

const clean = (n: string) => n.normalize("NFKC").replace(/[^\p{L}\p{N} _\-.]/gu, "").trim().slice(0, CFG.maxNameLen);

async function verifyToken(token: string): Promise<{ id: number; username: string } | null> {
  if (!token || !ACCOUNT_URL) return null;
  try {
    const r = await fetch(`${ACCOUNT_URL}/internal/verify`, { method: "POST", headers: { "x-service-key": SERVICE_KEY, "content-type": "application/json" },
      body: JSON.stringify({ token }), signal: AbortSignal.timeout(2500) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

function strike(s: Session, why: string) {
  s.strikes++;
  console.warn(`[anti-cheat] ${s.ip} acct=${s.accountId} strike ${s.strikes}/${MAX_STRIKES}: ${why}`);
  if (s.strikes >= MAX_STRIKES) kick(s, "kicked: suspicious activity");
}
function kick(s: Session, reason: string) {
  s.send(P.encodeEvent(P.Evt.Kick, 0, 0, reason));
  sockets.get(s)?.close(1008, reason.slice(0, 100));
}

game.onPlayerDeath = (s, _killer, xp, seconds) => {
  if (!ACCOUNT_URL || !s.accountId) return;
  const tier = 0; void tier;
  fetch(`${ACCOUNT_URL}/internal/stats`, { method: "POST", headers: { "x-service-key": SERVICE_KEY, "content-type": "application/json" },
    body: JSON.stringify({ accountId: s.accountId, xp: Math.floor(xp), kills: s.kills, seconds }), signal: AbortSignal.timeout(3000) }).catch(() => {});
};

const server = Bun.serve<Session>({
  port: PORT,
  async fetch(req, srv) {
    const url = new URL(req.url);
    const ip = srv.requestIP(req)?.address ?? "?";
    if (url.pathname === "/ws") {
      if (bans.has(ip)) return new Response("banned", { status: 403 });
      if (game.sessions.size >= MAX_PLAYERS) return new Response("full", { status: 503 });
      const s: Session = { id: -1, alive: false, name: "", accountId: null, ip, send: () => {}, close: () => {}, lastSeq: 0, known: new Map(),
        strikes: 0, msgCount: 0, msgWindow: 0, bornTick: 0, kills: 0, duel: null, duelReq: null };
      return srv.upgrade(req, { data: s }) ? undefined : new Response("upgrade failed", { status: 400 });
    }
    if (url.pathname === "/health") return Response.json({ ok: true, server: SERVER_ID, region: REGION, players: game.sessions.size, entities: game.ecs.count, tickMs: +game.tickMsAvg.toFixed(3) });
    if (url.pathname === "/metrics") return new Response(
      `players ${game.sessions.size}\nentities ${game.ecs.count}\ntick_ms ${game.tickMsAvg.toFixed(3)}\n`, { headers: { "content-type": "text/plain" } });
    if (url.pathname.startsWith("/admin/")) {                       // moderation tools
      if (!ADMIN_KEY || req.headers.get("x-admin-key") !== ADMIN_KEY) return new Response("forbidden", { status: 403 });
      if (url.pathname === "/admin/players") return Response.json([...game.sessions.values()].map(s => ({ id: s.id, name: s.name, ip: s.ip, account: s.accountId, strikes: s.strikes })));
      if (req.method === "POST" && url.pathname === "/admin/kick") {
        const { id, ban } = await req.json() as { id: number; ban?: boolean };
        const s = game.sessions.get(id); if (!s) return new Response("no such player", { status: 404 });
        if (ban) bans.add(s.ip);
        kick(s, ban ? "banned by moderator" : "kicked by moderator"); return Response.json({ ok: true });
      }
    }
    return new Response("not found", { status: 404 });
  },
  websocket: {
    maxPayloadLength: 512, idleTimeout: 60, perMessageDeflate: false,
    open(ws) {
      const s = ws.data;
      s.send = b => { if (ws.getBufferedAmount() < 256 * 1024) ws.sendBinary(b); };   // drop for slow consumers
      s.close = () => ws.close();
      sockets.set(s, ws);
    },
    async message(ws, raw) {
      const s = ws.data;
      if (typeof raw === "string") return strike(s, "text frame");
      const now = Math.floor(Date.now() / 1000);
      if (s.msgWindow !== now) { s.msgWindow = now; s.msgCount = 0; }
      if (++s.msgCount > MAX_MSG_PER_SEC) { if (s.msgCount === MAX_MSG_PER_SEC + 1) strike(s, "rate limit"); return; }
      let m: P.ClientMsg;
      try { m = P.decodeClient(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)); }
      catch (e) { if (e instanceof ProtocolError) return strike(s, e.message); throw e; }
      switch (m.t) {
        case P.C.Join: {
          if (s.alive) return strike(s, "double join");
          if (s.id === -2) return;
          s.id = -2;   // join in progress
          const acct = await verifyToken(m.token);
          s.accountId = acct?.id ?? null;
          s.name = clean(acct?.username ?? m.name) || "Player" + (Math.random() * 1000 | 0);
          s.id = -1;
          game.join(s);
          break;
        }
        case P.C.Input: game.setInput(s, m.seq, m.angle, m.mag, m.ability); break;
        case P.C.Evolve: game.evolve(s, m.animalId); break;
        case P.C.Duel: game.duelMsg(s, m.target, m.act); break;
        case P.C.Ping: s.send(P.encodePong(m.ts)); break;
      }
    },
    close(ws) { sockets.delete(ws.data); game.leave(ws.data); },
  },
});

// fixed-step loop with catch-up (bounded)
let last = performance.now(), acc = 0;
const stepMs = 1000 / CFG.tickRate;
setInterval(() => {
  const now = performance.now();
  acc += Math.min(250, now - last); last = now;
  while (acc >= stepMs) { game.step(); acc -= stepMs; }
}, 5);

startRegionHeartbeat({ id: SERVER_ID, region: REGION, url: PUBLIC_WS, maxPlayers: MAX_PLAYERS, stats: () => ({ players: game.sessions.size, tickMs: game.tickMsAvg }) });
console.log(`[game-server] ${SERVER_ID} listening on :${server.port} seed=${seed} entities=${game.ecs.count}`);
