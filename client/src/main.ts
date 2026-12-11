import { Net } from "./networking/net";
import { GameState } from "./gameplay/state";
import { Camera } from "./camera/camera";
import { Controls } from "./controls/controls";
import { createRenderer, terrainImage, type Drawable, type Label } from "./rendering/renderer";
import { DB, animalColor, FOOD_COLOR } from "./animals/db";
import * as P from "../../shared/protocols/protocol";
import { CFG } from "../../shared/configurations/game";
import { EntityFlag } from "../../shared/types";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("gl"), overlay = $<HTMLCanvasElement>("ov");
const forceFallback = new URLSearchParams(location.search).has("canvas2d");
const renderer = createRenderer(canvas, overlay, forceFallback);
const state = new GameState(), camera = new Camera();
const controls = new Controls(canvas, $("ability"));
controls.onZoom = f => camera.zoomBy(f);
let net: Net | null = null, playing = false, token = localStorage.getItem("token") ?? "", myName = "";
let dpr = 1, W = innerWidth, H = innerHeight, lb: { id: number; name: string; xp: number }[] = [], deathShown = false;
let miniBase: HTMLCanvasElement | null = null;

// ---------- sprites from fetched assets (optional: assets/index.json made by scripts/build_asset_index.py) ----------
type AssetIdx = Record<string, Record<string, string[]>>;
let assetIdx: AssetIdx = {};
const imgCache = new Map<string, HTMLImageElement | null>();
fetch("/assets/index.json").then(r => (r.ok ? r.json() : {})).then(j => (assetIdx = j)).catch(() => {});
function img(path: string) {
  let i = imgCache.get(path);
  if (i === undefined) { imgCache.set(path, null); const im = new Image(); im.onload = () => imgCache.set(path, im); im.src = "/assets/" + path; }
  return i ?? null;
}
function sprite(cat: "animals" | "food", key: string, t: number): HTMLImageElement | null {
  const frames = (cat === "animals" && assetIdx.animations?.[key]) || assetIdx[cat]?.[key];
  if (!frames?.length) return null;
  return img(frames[Math.floor(t / 83) % frames.length]);
}

// ---------- resize ----------
function resize() {
  const q = Number(($<HTMLSelectElement>("quality")).value);
  dpr = Math.min(devicePixelRatio || 1, q);
  W = innerWidth; H = innerHeight; renderer.resize(W, H, dpr);
}
window.addEventListener("resize", resize); $("quality").addEventListener("change", resize);
$("gfx").textContent = `Renderer: ${renderer.kind}${"gpu" in navigator ? " (WebGPU available; WebGPU backend not implemented, using WebGL2)" : ""}`;
resize();

// ---------- menu / accounts ----------
const nameInput = $<HTMLInputElement>("name"); nameInput.value = localStorage.getItem("name") ?? "";
const status = (s: string) => ($("status").textContent = s);
async function api(path: string, method = "GET", body?: unknown) {
  const r = await fetch("/api" + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) as any };
}
async function refreshMenu() {
  const r = await api("/servers");
  const sel = $<HTMLSelectElement>("region"); sel.innerHTML = "";
  const regions = r.ok ? Object.entries(r.data.regions as Record<string, any>) : [];
  for (const [name, v] of regions) sel.add(new Option(`${name} — ${v.players} online`, name));
  if (!regions.length) { sel.add(new Option("no servers online", "")); status("No game servers are online."); } else status("");
  const g = await api("/leaderboard");
  $("globalLb").innerHTML = g.ok ? (g.data.rows as any[]).slice(0, 10).map(x => `<li>${esc(x.username)} — ${x.best_xp.toLocaleString()}</li>`).join("") || "<li>no scores yet</li>" : "";
  if (token) {
    const me = await api("/me");
    if (me.ok) { $("loggedOut").hidden = true; $("loggedIn").hidden = false; $("acctSummary").textContent = "Signed in: " + me.data.username;
      const s = me.data.stats; $("me").innerHTML = `Best XP: ${s.best_xp ?? 0} · Kills: ${s.kills ?? 0}<br>Achievements: ${me.data.achievements.join(", ") || "none"}<br>Daily: ${me.data.quests.map((q: any) => `${q.key} ${q.progress}/${q.goal}`).join(" · ")}`;
      nameInput.value = me.data.username; nameInput.disabled = true; }
    else { token = ""; localStorage.removeItem("token"); }
  }
}
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
async function auth(kind: "login" | "register") {
  const r = await api("/" + kind, "POST", { username: $<HTMLInputElement>("user").value, password: $<HTMLInputElement>("pass").value });
  $("acctMsg").textContent = r.ok ? "" : r.data.error ?? "failed";
  if (r.ok) { token = r.data.token; localStorage.setItem("token", token); $<HTMLInputElement>("pass").value = ""; refreshMenu(); }
}
$("login").onclick = () => auth("login"); $("register").onclick = () => auth("register");
$("logout").onclick = async () => { await api("/logout", "POST"); token = ""; localStorage.removeItem("token"); nameInput.disabled = false; $("loggedOut").hidden = false; $("loggedIn").hidden = true; $("acctSummary").textContent = "Account"; };

// ---------- connect ----------
async function play() {
  myName = nameInput.value.trim() || "Player"; localStorage.setItem("name", myName);
  status("Finding a server…");
  const mm = await api("/matchmake?region=" + encodeURIComponent($<HTMLSelectElement>("region").value));
  if (!mm.ok) return status(mm.data.error ?? "no servers available");
  net?.close(); deathShown = false;
  net = new Net(onNet); net.connect(mm.data.url, myName, token);
  status("Connecting to " + mm.data.region + "…");
}
$("play").onclick = play; $("again").onclick = () => { $("death").hidden = true; play(); };
nameInput.addEventListener("keydown", e => e.key === "Enter" && play());

function onNet(m: any) {
  switch (m.t) {
    case "open": break;
    case "close": if (playing) { playing = false; $("hud").hidden = true; $("menu").hidden = false; status("Disconnected: " + m.reason); refreshMenu(); } else status("Connection failed"); break;
    case P.S.Welcome:
      state.welcome(m.seed, m.selfId); renderer.setWorld(state.world); miniBase = document.createElement("canvas"); miniBase.width = miniBase.height = state.world.n;
      miniBase.getContext("2d")!.putImageData(terrainImage(state.world), 0, 0);
      playing = true; $("menu").hidden = true; $("hud").hidden = false; $("death").hidden = true; break;
    case "snap": {
      const first = !state.self;
      state.onSnapshot(m.tick, m.ack, m.self, m.buf, performance.now());
      if (first) camera.snap(m.self.x, m.self.y);
      break;
    }
    case P.S.Info: state.names.set(m.id, { name: m.name, animalId: m.animalId }); break;
    case P.S.Leaderboard: lb = m.rows; break;
    case P.S.Pong: state.pingMs = performance.now() - m.ts; break;
    case P.S.Event: onEvent(m); break;
  }
}
function toast(html: string, ms = 5000, onclick?: (b: HTMLElement) => void) {
  const d = document.createElement("div"); d.innerHTML = html; $("toast").append(d); onclick?.(d); setTimeout(() => d.remove(), ms);
}
function onEvent(m: { evt: number; a: number; b: number; text: string }) {
  switch (m.evt) {
    case P.Evt.Death: {
      playing = false; const xp = Math.floor(state.self?.xp ?? 0);
      $("deathMsg").textContent = `Eaten by ${m.text}. You reached ${DB.get(state.self?.animalId ?? 1).name} with ${xp.toLocaleString()} XP.`;
      $("death").hidden = false; deathShown = true; break;
    }
    case P.Evt.Evolved: toast(`Evolved into <b>${DB.get(m.a).name}</b>!`); break;
    case P.Evt.DuelRequest: toast(`<b>${esc(m.text)}</b> challenges you to a duel <button data-y>Accept</button><button data-n>Decline</button>`, 15000, d => {
      d.querySelector("[data-y]")!.addEventListener("click", () => { net?.send(P.encodeDuel(m.a, P.DuelAct.Accept)); d.remove(); });
      d.querySelector("[data-n]")!.addEventListener("click", () => { net?.send(P.encodeDuel(m.a, P.DuelAct.Decline)); d.remove(); }); }); break;
    case P.Evt.DuelCountdown: $("countdown").textContent = String(m.a); break;
    case P.Evt.DuelStart: $("countdown").textContent = "FIGHT!"; setTimeout(() => ($("countdown").textContent = ""), 900); break;
    case P.Evt.DuelEnd: toast(m.a === state.selfId ? "You won the duel! +bonus XP" : "You lost the duel"); break;
    case P.Evt.Kick: status(m.text); break;
  }
}

// ---------- HUD ----------
let hudAt = 0, evolveKey = "";
function updateHud(now: number) {
  const s = state.self; if (!s) return;
  if (now - hudAt < 100) return; hudAt = now;
  const def = DB.get(s.animalId);
  $("animalName").textContent = `${def.name} · Tier ${def.tier}`;
  const nextXp = def.evolvesTo.length ? Math.min(...def.evolvesTo.map(i => DB.get(i).xpRequired)) : 0;
  const pct = nextXp ? Math.max(0, Math.min(1, (s.xp - def.xpRequired) / (nextXp - def.xpRequired))) : 1;
  ($("xpBar") as HTMLElement).style.width = pct * 100 + "%"; $("xpText").textContent = nextXp ? `${Math.floor(s.xp).toLocaleString()} / ${nextXp.toLocaleString()} XP` : `${Math.floor(s.xp).toLocaleString()} XP (max)`;
  ($("hpBar") as HTMLElement).style.width = (s.hp / s.maxHp) * 100 + "%";
  for (const [id, v] of [["mAir", s.air], ["mHeat", s.heat], ["mThirst", s.thirst]] as const) { const el = $(id); el.style.display = v < 99 ? "" : "none"; (el.firstElementChild as HTMLElement).style.width = v + "%"; }
  $("ability").classList.toggle("cd", s.abilityCd > 0); $("ability").style.display = def.ability ? "" : "none";
  const opts = def.evolvesTo.map(i => DB.get(i)).filter(o => s.xp >= o.xpRequired), key = opts.map(o => o.id).join();
  if (key !== evolveKey) { evolveKey = key; const box = $("evolve"); box.innerHTML = ""; opts.forEach((o, i) => { const b = document.createElement("button"); b.textContent = `[${i + 1}] Evolve: ${o.name}`; b.onclick = () => net?.send(P.encodeEvolve(o.id)); box.append(b); }); }
  $("lbRows").innerHTML = lb.map(r => `<li class="${r.id === state.selfId ? "me" : ""}">${esc(r.name)} — ${Math.floor(r.xp).toLocaleString()}</li>`).join("");
  // duel button: nearest human within range
  let best: { id: number; d: number } | null = null;
  for (const e of state.ents.values()) {
    if (e.kind !== 0 || e.id === state.selfId) continue; const p = e.pts[e.pts.length - 1]; if (!p || (p.flags & EntityFlag.Bot)) continue;
    const d = Math.hypot(p.x - state.me.x, p.y - state.me.y); if (d < 800 && (!best || d < best.d)) best = { id: e.id, d };
  }
  const db = $("duelBtn"); db.hidden = !best;
  if (best) { db.textContent = `⚔ Duel ${state.names.get(best.id)?.name ?? ""}`; const id = best.id; db.onclick = () => { net?.send(P.encodeDuel(id, P.DuelAct.Request)); toast("Duel request sent"); }; }
  $("debug").textContent = `${renderer.kind} · ping ${Math.round(state.pingMs)}ms · ents ${state.ents.size}`;
  drawMini();
}
window.addEventListener("keydown", e => { if (!playing) return; const n = Number(e.key); if (n >= 1 && n <= 3) ($("evolve").children[n - 1] as HTMLElement | undefined)?.click(); });
function drawMini() {
  const c = ($("mini") as HTMLCanvasElement).getContext("2d")!; c.clearRect(0, 0, 140, 140);
  if (miniBase) { c.imageSmoothingEnabled = true; c.drawImage(miniBase, 0, 0, 140, 140); }
  c.fillStyle = "#fff"; c.strokeStyle = "#000"; const k = 140 / CFG.worldSize;
  c.beginPath(); c.arc(state.me.x * k, state.me.y * k, 4, 0, 6.3); c.fill(); c.stroke();
}

// ---------- main loop ----------
const STEP = 1000 / CFG.tickRate;
let last = performance.now(), acc = 0, pingAt = 0;
function loop(now: number) {
  requestAnimationFrame(loop);
  const dtMs = Math.min(100, now - last); last = now;
  if (playing && state.self) {
    acc += dtMs;
    while (acc >= STEP) {
      acc -= STEP;
      const inp = controls.sample(W, H);
      const seq = state.predict(inp.angle, inp.mag);
      net?.send(P.encodeInput(seq, inp.angle, inp.mag, inp.ability));
    }
    if (now - pingAt > 2000) { pingAt = now; net?.send(P.encodePing(Math.floor(now))); }
    const def = DB.get(state.self.animalId);
    camera.update(state.me.x, state.me.y, def.radius, W, H, dtMs / 1000);
    render(now); updateHud(now);
  } else if (!deathShown && state.self) render(now);
  else if (!state.self) { camera.update(3000 + Math.cos(now / 9000) * 600, 3000 + Math.sin(now / 9000) * 600, 20, W, H, dtMs / 1000); if (state.world) render(now); }
}
const items: Drawable[] = [], labels: Label[] = [];
function render(now: number) {
  if (!state.world) return;
  items.length = 0; labels.length = 0;
  const hw = W / camera.scale / 2 + 120, hh = H / camera.scale / 2 + 120;
  for (const e of state.ents.values()) {
    if (e.id === state.selfId) continue;
    const p = state.pose(e, now); if (!p) continue;
    if (Math.abs(p.x - camera.x) > hw || Math.abs(p.y - camera.y) > hh) continue;
    if (e.kind === 1) {
      const f = DB.foods[p.type]; items.push({ x: p.x, y: p.y, r: 8, angle: 0, rgb: FOOD_COLOR[p.type] ?? [1, 1, 1], alpha: 1, flags: 0, kind: 1, sprite: f ? sprite("food", f.key, now) : null });
    } else {
      const def = DB.byId[p.type]; if (!def) continue;
      const diving = (p.flags & EntityFlag.Diving) !== 0, info = state.names.get(e.id);
      items.push({ x: p.x, y: p.y, r: def.radius, angle: p.a, rgb: animalColor(def.id), alpha: diving ? 0.45 : 1, flags: p.flags, kind: 0, sprite: sprite("animals", def.key, now) });
      labels.push({ x: p.x, y: p.y, r: def.radius, text: (p.flags & EntityFlag.Bot) ? "" : info?.name ?? "", hp: p.hp });
    }
  }
  const s = state.self;
  if (s) {
    const def = DB.get(s.animalId), a = state.me;
    items.push({ x: a.x, y: a.y, r: def.radius, angle: a.angle, rgb: animalColor(def.id), alpha: s.abilityActive && def.ability?.kind === "dive" ? 0.6 : 1,
      flags: s.abilityActive && def.ability?.kind === "harden" ? EntityFlag.Hardened : 0, kind: 0, sprite: sprite("animals", def.key, now) });
    labels.push({ x: a.x, y: a.y, r: def.radius, text: myName, hp: s.hp / s.maxHp });
  }
  renderer.frame({ x: camera.x, y: camera.y, scale: camera.scale, w: W, h: H }, items, labels);
}
requestAnimationFrame(loop);
refreshMenu(); setInterval(() => { if (!playing) refreshMenu(); }, 15000);
