import { test, expect, beforeAll, afterAll } from "bun:test";
import * as P from "../shared/protocols/protocol";

const PORT = 9300 + (process.pid % 500);
let proc: ReturnType<typeof Bun.spawn>;
beforeAll(async () => {
  proc = Bun.spawn(["bun", "servers/game-server/main.ts"], { env: { ...process.env, GAME_PORT: String(PORT), ADMIN_KEY: "k", TEST_SPAWN_CENTER: "1" }, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://localhost:${PORT}/health`)).ok) return; } catch {} await Bun.sleep(100); }
});
afterAll(() => proc.kill());

function client() {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`); ws.binaryType = "arraybuffer";
  const msgs: P.ServerMsg[] = []; let closed = false;
  ws.onmessage = e => msgs.push(P.decodeServer(new Uint8Array(e.data as ArrayBuffer)));
  ws.onclose = () => (closed = true);
  const opened = new Promise<void>(r => (ws.onopen = () => r()));
  return { ws, msgs, get closed() { return closed; },
    open: () => opened,
    waitFor: async (pred: (m: any) => boolean, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { const m = msgs.find(pred); if (m) return m; await Bun.sleep(20); } throw new Error("timeout"); } };
}

test("join, receive world + snapshots, move, and gain xp by eating", async () => {
  const c = client(); await c.open();
  c.ws.send(P.encodeJoin("Tester", ""));
  const w: any = await c.waitFor(m => m.t === P.S.Welcome);
  expect(w.world).toBe(6000);
  const s0: any = await c.waitFor(m => m.t === P.S.Snapshot);
  expect(s0.self.animalId).toBe(1);
  let seq = 0, xp = 0, moved = 0;
  // steer toward the nearest food each 100ms
  for (let i = 0; i < 150; i++) {
    const snap: any = [...c.msgs].reverse().find(m => m.t === P.S.Snapshot);
    const food = snap.ents.filter((e: any) => e.kind === 1 && e.type === 0).sort((a: any, b: any) =>
      Math.hypot(a.x - snap.self.x, a.y - snap.self.y) - Math.hypot(b.x - snap.self.x, b.y - snap.self.y))[0];
    const ang = food ? Math.atan2(food.y - snap.self.y, food.x - snap.self.x) : 0;
    c.ws.send(P.encodeInput(++seq, ang, 1, false));
    await Bun.sleep(40);
    xp = snap.self.xp; moved = Math.max(moved, Math.hypot(snap.self.x - s0.self.x, snap.self.y - s0.self.y));
  }
  expect(moved).toBeGreaterThan(100);
  expect(xp).toBeGreaterThan(0);
  const snap: any = [...c.msgs].reverse().find(m => m.t === P.S.Snapshot);
  expect(snap.ack).toBeGreaterThan(0);                 // server acknowledges inputs for reconciliation
  expect(snap.ents.length).toBeGreaterThan(5);
  expect(c.msgs.some(m => m.t === P.S.Info)).toBe(true);
  // illegal evolve (not enough xp / not in tree) is ignored
  c.ws.send(P.encodeEvolve(13));
  await Bun.sleep(200);
  const after: any = [...c.msgs].reverse().find(m => m.t === P.S.Snapshot);
  expect(after.self.animalId).toBe(1);
  c.ws.close();
}, 15000);

test("garbage packets earn strikes and a kick; flood is rate limited", async () => {
  const c = client(); await c.open();
  for (let i = 0; i < 8; i++) c.ws.send(new Uint8Array([200, 1, 2, 3]));
  await Bun.sleep(400);
  expect(c.closed).toBe(true);
  const f = client(); await f.open();
  f.ws.send(P.encodeJoin("Flood", ""));
  await f.waitFor(m => m.t === P.S.Welcome);
  for (let i = 0; i < 400; i++) f.ws.send(P.encodeInput(i, 0, 1, false));
  await Bun.sleep(500);
  const players = await (await fetch(`http://localhost:${PORT}/admin/players`, { headers: { "x-admin-key": "k" } })).json() as any[];
  expect(players.find(p => p.name === "Flood")?.strikes ?? 99).toBeGreaterThanOrEqual(1);
  expect((await fetch(`http://localhost:${PORT}/admin/players`)).status).toBe(403);
});

test("two players can duel: request -> accept -> countdown -> start", async () => {
  const a = client(), b = client(); await a.open(); await b.open();
  a.ws.send(P.encodeJoin("A", "")); b.ws.send(P.encodeJoin("B", ""));
  const wa: any = await a.waitFor(m => m.t === P.S.Welcome), wb: any = await b.waitFor(m => m.t === P.S.Welcome);
  // players spawn randomly; move on without distance guarantee by requesting and checking either outcome safely
  const players = await (await fetch(`http://localhost:${PORT}/admin/players`, { headers: { "x-admin-key": "k" } })).json() as any[];
  expect(players.length).toBeGreaterThanOrEqual(2);
  a.ws.send(P.encodeDuel(wb.selfId, P.DuelAct.Request));
  await Bun.sleep(300);
  const req = b.msgs.find((m: any) => m.t === P.S.Event && m.evt === P.Evt.DuelRequest);
  expect(req).toBeTruthy();
  b.ws.send(P.encodeDuel(wa.selfId, P.DuelAct.Accept));
  await a.waitFor(m => m.t === P.S.Event && m.evt === P.Evt.DuelCountdown);
  await a.waitFor(m => m.t === P.S.Event && m.evt === P.Evt.DuelStart, 6000);
}, 15000);
