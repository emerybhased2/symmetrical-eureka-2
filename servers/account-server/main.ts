// Account server: registration, login/logout, sessions, stats, leaderboards, achievements, quests, settings, reports.
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync, mkdirSync } from "node:fs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const PORT = Number(process.env.ACCOUNT_PORT ?? 9003);
const DB_PATH = process.env.DB_PATH ?? "./data/accounts.sqlite";
const SERVICE_KEY = process.env.SERVICE_KEY ?? "dev-service-key";
const SESSION_DAYS = 30;
const MIGRATIONS = new URL("../../database/migrations/", import.meta.url).pathname;

mkdirSync(DB_PATH.split("/").slice(0, -1).join("/") || ".", { recursive: true });
export const db = new Database(DB_PATH, { create: true });
db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");

export function migrate() {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const done = new Set(db.query("SELECT name FROM schema_migrations").all().map((r: any) => r.name));
  for (const f of readdirSync(MIGRATIONS).filter(f => f.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    db.transaction(() => { db.exec(readFileSync(MIGRATIONS + f, "utf8")); db.query("INSERT INTO schema_migrations VALUES (?, ?)").run(f, now()); })();
    console.log("[db] applied", f);
  }
}
const now = () => Math.floor(Date.now() / 1000);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
migrate();

// ---------- helpers ----------
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const err = (status: number, message: string) => json({ error: message }, status);

const buckets = new Map<string, { n: number; reset: number }>();
function limited(key: string, max: number, windowSec: number) {
  const t = Date.now(), b = buckets.get(key);
  if (!b || b.reset < t) { buckets.set(key, { n: 1, reset: t + windowSec * 1000 }); return false; }
  return ++b.n > max;
}
setInterval(() => { const t = Date.now(); for (const [k, b] of buckets) if (b.reset < t) buckets.delete(k); }, 60000).unref?.();

const USER_RE = /^[A-Za-z0-9_]{3,16}$/;
function auth(req: Request): { id: number; username: string; role: string } | null {
  const h = req.headers.get("authorization");
  if (!h?.startsWith("Bearer ")) return null;
  const row = db.query(`SELECT a.id, a.username, a.role FROM sessions s JOIN accounts a ON a.id = s.account_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND a.banned = 0`).get(sha(h.slice(7)), now()) as any;
  return row ?? null;
}
function newSession(accountId: number, ip: string) {
  const token = randomBytes(32).toString("base64url");
  db.query("INSERT INTO sessions VALUES (?,?,?,?,?)").run(sha(token), accountId, now(), now() + SESSION_DAYS * 86400, ip);
  return token;
}
function serviceOk(req: Request) {
  const a = Buffer.from(req.headers.get("x-service-key") ?? ""), b = Buffer.from(SERVICE_KEY);
  return a.length === b.length && timingSafeEqual(a, b);
}
async function body(req: Request): Promise<any> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > 8192) throw new Error("too large");
  try { return await req.json(); } catch { throw new Error("invalid json"); }
}

const ACHIEVEMENTS: Record<string, (s: any) => boolean> = {
  first_blood: s => s.kills >= 1, hunter_50: s => s.kills >= 50, xp_1k: s => s.best_xp >= 1000,
  xp_10k: s => s.best_xp >= 10000, xp_100k: s => s.best_xp >= 100000, veteran_100: s => s.games >= 100,
};
const today = () => new Date().toISOString().slice(0, 10);
const QUESTS = [{ key: "earn_xp", goal: 2000 }, { key: "get_kills", goal: 5 }];

function recordGame(accountId: number, xp: number, kills: number, seconds: number) {
  db.query(`INSERT INTO player_stats (account_id, best_xp, total_xp, kills, deaths, games, seconds_played, updated_at) VALUES (?,?,?,?,1,1,?,?)
    ON CONFLICT(account_id) DO UPDATE SET best_xp = MAX(best_xp, excluded.best_xp), total_xp = total_xp + excluded.total_xp,
    kills = kills + excluded.kills, deaths = deaths + 1, games = games + 1, seconds_played = seconds_played + excluded.seconds_played, updated_at = excluded.updated_at`)
    .run(accountId, xp, xp, kills, seconds, now());
  const st = db.query("SELECT * FROM player_stats WHERE account_id = ?").get(accountId) as any;
  for (const [k, fn] of Object.entries(ACHIEVEMENTS)) if (fn(st)) db.query("INSERT OR IGNORE INTO achievements VALUES (?,?,?)").run(accountId, k, now());
  for (const q of QUESTS) {
    const add = q.key === "earn_xp" ? xp : kills;
    db.query(`INSERT INTO quests VALUES (?,?,?,?,?) ON CONFLICT(account_id,key,day) DO UPDATE SET progress = MIN(goal, progress + ?)`)
      .run(accountId, q.key, today(), Math.min(q.goal, add), q.goal, add);
  }
}

// ---------- routes ----------
export async function handle(req: Request, ip: string): Promise<Response> {
  const url = new URL(req.url), p = url.pathname, m = req.method;
  try {
    if (p === "/health") return json({ ok: true });
    if (p.startsWith("/internal/")) {
      if (!serviceOk(req)) return err(403, "forbidden");
      const b = await body(req);
      if (p === "/internal/verify") {
        const row = db.query(`SELECT a.id, a.username FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ? AND s.expires_at > ? AND a.banned = 0`)
          .get(sha(String(b.token)), now());
        return row ? json(row) : err(401, "invalid token");
      }
      if (p === "/internal/stats") {
        const xp = Math.max(0, Math.min(1e9, Math.floor(Number(b.xp)))), kills = Math.max(0, Math.min(1e5, Math.floor(Number(b.kills)))), sec = Math.max(0, Math.min(1e6, Math.floor(Number(b.seconds))));
        if (![xp, kills, sec, Number(b.accountId)].every(Number.isFinite)) return err(400, "bad stats");
        recordGame(Number(b.accountId), xp, kills, sec); return json({ ok: true });
      }
      return err(404, "not found");
    }
    if (!p.startsWith("/api/")) return err(404, "not found");

    if (m === "POST" && (p === "/api/register" || p === "/api/login")) {
      if (limited(`auth:${ip}`, p === "/api/login" ? 10 : 5, 60)) return err(429, "too many attempts, slow down");
      const b = await body(req);
      const username = String(b.username ?? ""), password = String(b.password ?? "");
      if (!USER_RE.test(username)) return err(400, "username must be 3-16 letters, digits or _");
      if (password.length < 8 || password.length > 128) return err(400, "password must be 8-128 characters");
      if (p === "/api/register") {
        if (db.query("SELECT 1 FROM accounts WHERE username = ?").get(username)) return err(409, "username taken");
        const hash = await Bun.password.hash(password, { algorithm: "argon2id" });
        const r = db.query("INSERT INTO accounts (username, password_hash, created_at) VALUES (?,?,?)").run(username, hash, now());
        return json({ token: newSession(Number(r.lastInsertRowid), ip), username }, 201);
      }
      const row = db.query("SELECT id, username, password_hash, banned FROM accounts WHERE username = ?").get(username) as any;
      let ok = false;
      if (row) ok = await Bun.password.verify(password, row.password_hash);
      else await Bun.password.hash(password, { algorithm: "argon2id" });   // equalise timing for unknown users
      if (!ok || row.banned) return err(401, "invalid username or password");
      return json({ token: newSession(row.id, ip), username: row.username });
    }
    if (m === "GET" && p === "/api/leaderboard") {
      const rows = db.query(`SELECT a.username, s.best_xp, s.kills, s.games FROM player_stats s JOIN accounts a ON a.id = s.account_id WHERE a.banned = 0 ORDER BY s.best_xp DESC LIMIT 25`).all();
      return json({ rows });
    }
    if (m === "GET" && p.startsWith("/api/profile/")) {
      const name = decodeURIComponent(p.slice(13));
      const row = db.query(`SELECT a.id, a.username, a.created_at, s.* FROM accounts a LEFT JOIN player_stats s ON s.account_id = a.id WHERE a.username = ? AND a.banned = 0`).get(name) as any;
      if (!row) return err(404, "no such player");
      const ach = db.query("SELECT key FROM achievements WHERE account_id = ?").all(row.id).map((r: any) => r.key);
      return json({ username: row.username, since: row.created_at, stats: { best_xp: row.best_xp ?? 0, kills: row.kills ?? 0, deaths: row.deaths ?? 0, games: row.games ?? 0, seconds_played: row.seconds_played ?? 0 }, achievements: ach });
    }
    const me = auth(req);
    if (!me) return err(401, "not signed in");
    if (m === "GET" && p === "/api/me") {
      const stats = db.query("SELECT best_xp,total_xp,kills,deaths,games,seconds_played FROM player_stats WHERE account_id = ?").get(me.id) ?? {};
      const ach = db.query("SELECT key FROM achievements WHERE account_id = ?").all(me.id).map((r: any) => r.key);
      const quests = QUESTS.map(q => (db.query("SELECT key, progress, goal FROM quests WHERE account_id=? AND key=? AND day=?").get(me.id, q.key, today()) as any) ?? { key: q.key, progress: 0, goal: q.goal });
      const settings = db.query("SELECT json FROM settings WHERE account_id = ?").get(me.id) as any;
      return json({ id: me.id, username: me.username, role: me.role, stats, achievements: ach, quests, settings: settings ? JSON.parse(settings.json) : {} });
    }
    if (m === "POST" && p === "/api/logout") {
      db.query("DELETE FROM sessions WHERE token_hash = ?").run(sha(req.headers.get("authorization")!.slice(7))); return json({ ok: true });
    }
    if (m === "PUT" && p === "/api/settings") {
      const b = await body(req); const s = JSON.stringify(b);
      if (s.length > 2048) return err(400, "settings too large");
      db.query("INSERT INTO settings VALUES (?,?) ON CONFLICT(account_id) DO UPDATE SET json = excluded.json").run(me.id, s); return json({ ok: true });
    }
    if (m === "POST" && p === "/api/change-password") {
      if (limited(`pw:${me.id}`, 5, 300)) return err(429, "too many attempts");
      const b = await body(req);
      const row = db.query("SELECT password_hash FROM accounts WHERE id = ?").get(me.id) as any;
      if (!(await Bun.password.verify(String(b.old ?? ""), row.password_hash))) return err(401, "wrong password");
      const np = String(b.new ?? ""); if (np.length < 8 || np.length > 128) return err(400, "password must be 8-128 characters");
      db.query("UPDATE accounts SET password_hash = ? WHERE id = ?").run(await Bun.password.hash(np, { algorithm: "argon2id" }), me.id);
      db.query("DELETE FROM sessions WHERE account_id = ? AND token_hash != ?").run(me.id, sha(req.headers.get("authorization")!.slice(7)));
      return json({ ok: true });
    }
    if (m === "POST" && p === "/api/report") {
      if (limited(`rep:${me.id}`, 5, 600)) return err(429, "too many reports");
      const b = await body(req);
      db.query("INSERT INTO reports (reporter_id, target_name, reason, created_at) VALUES (?,?,?,?)").run(me.id, String(b.target ?? "").slice(0, 32), String(b.reason ?? "").slice(0, 300), now());
      return json({ ok: true });
    }
    if (p.startsWith("/api/admin/")) {                                  // moderation
      if (me.role === "player") return err(403, "forbidden");
      if (m === "GET" && p === "/api/admin/reports") return json({ rows: db.query("SELECT * FROM reports WHERE status = 'open' ORDER BY id DESC LIMIT 100").all() });
      if (m === "POST" && p === "/api/admin/ban") {
        const b = await body(req);
        const r = db.query("UPDATE accounts SET banned = ? WHERE username = ? AND role = 'player'").run(b.banned === false ? 0 : 1, String(b.username));
        if (b.banned !== false) db.query("DELETE FROM sessions WHERE account_id = (SELECT id FROM accounts WHERE username = ?)").run(String(b.username));
        return json({ ok: r.changes > 0 });
      }
      if (m === "POST" && p === "/api/admin/resolve") { const b = await body(req); db.query("UPDATE reports SET status='closed' WHERE id = ?").run(Number(b.id)); return json({ ok: true }); }
    }
    return err(404, "not found");
  } catch (e: any) {
    if (e?.message === "too large" || e?.message === "invalid json") return err(400, e.message);
    console.error("[account]", e); return err(500, "internal error");
  }
}

if (import.meta.main) {
  // hourly cleanup of expired sessions
  setInterval(() => db.query("DELETE FROM sessions WHERE expires_at < ?").run(now()), 3600_000).unref?.();
  const srv = Bun.serve({ port: PORT, fetch: (req, s) => handle(req, s.requestIP(req)?.address ?? "?") });
  console.log(`[account-server] listening on :${srv.port} db=${DB_PATH}`);
}
