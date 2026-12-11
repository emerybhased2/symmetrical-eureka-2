import { test, expect } from "bun:test";
process.env.DB_PATH = `/tmp/claude-0/s/277581594859/scratchpad/acct-${process.pid}.sqlite`;
process.env.SERVICE_KEY = "svc";
const { handle } = await import("../servers/account-server/main");
const call = (method: string, path: string, body?: any, headers: Record<string, string> = {}) =>
  handle(new Request("http://x" + path, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined }), "1.2.3.4");

test("register, login, me, logout, bad input", async () => {
  expect((await call("POST", "/api/register", { username: "a", password: "longenough" })).status).toBe(400);
  expect((await call("POST", "/api/register", { username: "bob_1", password: "short" })).status).toBe(400);
  const r = await call("POST", "/api/register", { username: "bob_1", password: "correct horse" });
  expect(r.status).toBe(201);
  expect((await call("POST", "/api/register", { username: "BOB_1", password: "correct horse" })).status).toBe(409);   // case-insensitive unique
  const { token } = await r.json() as any;
  const me: any = await (await call("GET", "/api/me", undefined, { authorization: `Bearer ${token}` })).json();
  expect(me.username).toBe("bob_1");
  expect((await call("POST", "/api/login", { username: "bob_1", password: "wrong password" })).status).toBe(401);
  const l = await call("POST", "/api/login", { username: "bob_1", password: "correct horse" });
  expect(l.status).toBe(200);
  await call("POST", "/api/logout", undefined, { authorization: `Bearer ${token}` });
  expect((await call("GET", "/api/me", undefined, { authorization: `Bearer ${token}` })).status).toBe(401);
});

test("service-only endpoints, stats, achievements, leaderboard", async () => {
  const { token } = await (await call("POST", "/api/login", { username: "bob_1", password: "correct horse" })).json() as any;
  expect((await call("POST", "/internal/verify", { token })).status).toBe(403);               // no service key
  const v: any = await (await call("POST", "/internal/verify", { token }, { "x-service-key": "svc" })).json();
  await call("POST", "/internal/stats", { accountId: v.id, xp: 1500, kills: 2, seconds: 60 }, { "x-service-key": "svc" });
  const me: any = await (await call("GET", "/api/me", undefined, { authorization: `Bearer ${token}` })).json();
  expect(me.stats.best_xp).toBe(1500);
  expect(me.achievements).toContain("first_blood"); expect(me.achievements).toContain("xp_1k");
  expect(me.quests.find((q: any) => q.key === "earn_xp").progress).toBe(1500);
  const lb: any = await (await call("GET", "/api/leaderboard")).json();
  expect(lb.rows[0].username).toBe("bob_1");
  expect((await call("PUT", "/api/settings", { music: false }, { authorization: `Bearer ${token}` })).status).toBe(200);
});

test("login is rate limited", async () => {
  let last = 0;
  for (let i = 0; i < 14; i++) last = (await call("POST", "/api/login", { username: "nobody", password: "whatever123" })).status;
  expect(last).toBe(429);
});
