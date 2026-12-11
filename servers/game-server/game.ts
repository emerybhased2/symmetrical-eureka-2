// Authoritative simulation: ECS-driven, fixed 30 Hz step. Clients only send intent (angle/mag/ability).
import { ECS } from "../../engine/ecs/world";
import { SpatialGrid } from "../../engine/physics/grid";
import { WorldMap, mulberry32, Tile } from "../../engine/simulation/world";
import { stepMovement, type Mover } from "../../engine/simulation/movement";
import { CFG } from "../../shared/configurations/game";
import type { AnimalDBIndex } from "../../shared/configurations/animals";
import { Biome, EntityFlag, EntityKind, type AnimalDef } from "../../shared/types";
import * as P from "../../shared/protocols/protocol";

export interface Session {
  id: number;              // entity id (valid while alive)
  alive: boolean;
  name: string;
  accountId: number | null;
  ip: string;
  send(b: Uint8Array): void;
  close(): void;
  lastSeq: number;
  known: Map<number, number>;   // entity id -> generation last announced
  strikes: number;
  msgCount: number; msgWindow: number;
  bornTick: number; kills: number;
  duel: { opp: number; pending?: boolean } | null;
  duelReq: { from: number; expires: number } | null;
}

interface Brain { homeX: number; homeY: number; tx: number; ty: number; next: number; line: string }

const BIOME_LINE = ["ocean", "land", "arctic", "desert", "volcano"];
const FOOD_TARGET = [320, 480, 150, 150, 110];
const BOT_TARGET = [16, 26, 10, 10, 8];
const FOOD_BY_BIOME = [1, 0, 2, 3, 4];
const MEAT = 5;
const gainScale = (tier: number) => Math.pow(1.9, tier - 1);

export class Game {
  readonly ecs = new ECS(CFG.maxEntities);
  readonly T = this.ecs.define({ x: "f32", y: "f32", vx: "f32", vy: "f32", angle: "f32", radius: "f32" });
  readonly A = this.ecs.define({ animal: "u8", xp: "f32", hp: "f32", air: "f32", heat: "f32", thirst: "f32",
    abCd: "f32", abT: "f32", biteCd: "f32", combat: "f32", flags: "u8", gen: "u16", inAngle: "f32", inMag: "f32", inAb: "u8" });
  readonly F = this.ecs.define({ kind: "u8", xp: "f32", ttl: "f32" });
  readonly world: WorldMap;
  readonly grid: SpatialGrid;
  readonly rng: () => number;
  readonly names: string[] = new Array(CFG.maxEntities).fill("");
  readonly sessions = new Map<number, Session>();      // by entity id (players only)
  readonly brains = new Map<number, Brain>();
  private readonly isBot = new Uint8Array(CFG.maxEntities);
  private readonly duelOpp = new Int32Array(CFG.maxEntities).fill(-1);
  private readonly duelSave = new Map<number, { x: number; y: number }>();
  private readonly arena = { x: CFG.worldSize / 2, y: CFG.worldSize / 2, r: 420 };
  private gen = 0;
  tick = 0;
  tickMsAvg = 0;
  private foodCount = [0, 0, 0, 0, 0];
  private botCount = [0, 0, 0, 0, 0];
  private mv: Mover = { x: 0, y: 0, vx: 0, vy: 0, angle: 0 };
  private snap = new P.SnapshotWriter();
  private pendingRespawn: { at: number; biome: number }[] = [];
  private duels: { a: number; b: number; startAt: number; active: boolean; lastCount: number }[] = [];
  onPlayerDeath?: (s: Session, killer: number, xp: number, seconds: number) => void;
  onKick?: (s: Session, reason: string) => void;

  constructor(readonly db: AnimalDBIndex, readonly seed: number) {
    this.world = new WorldMap(seed);
    this.grid = new SpatialGrid(CFG.worldSize, 200, CFG.maxEntities);
    this.rng = mulberry32(seed ^ 0xabcdef);
    for (let i = 0; i < 400; i++) this.spawnFood(this.pickFoodBiome());
    for (let b = 0; b < 5; b++) while (this.botCount[b] < BOT_TARGET[b]) if (!this.spawnBot(b)) break;
  }

  // ---------- spawning ----------
  private pickFoodBiome() { return this.rng() * 5 | 0; }
  def(id: number): AnimalDef { return this.db.get(this.A.cols.animal[id]); }

  spawnFood(biome: number, atX?: number, atY?: number, kind?: number, xp = 0): number {
    const pt = atX === undefined ? this.world.randomPoint(this.rng, biome, false) ?? (biome === Biome.Ocean ? this.world.randomPoint(this.rng, biome, true) : null) : { x: atX, y: atY! };
    if (!pt) return -1;
    if (biome === Biome.Ocean) { /* algae floats in water */ }
    const id = this.ecs.create(); if (id < 0) return -1;
    const t = this.T.cols, f = this.F.cols;
    t.x[id] = pt.x; t.y[id] = pt.y; t.vx[id] = t.vy[id] = 0; t.radius[id] = 8; t.angle[id] = 0;
    const tb = this.world.biomeAt(pt.x, pt.y);
    f.kind[id] = kind ?? (this.world.isWater(pt.x, pt.y) ? 1 : FOOD_BY_BIOME[tb]);
    f.xp[id] = xp; f.ttl[id] = kind === MEAT ? 40 : 0;
    this.ecs.add(id, this.T, this.F);
    if (kind === undefined) this.foodCount[tb]++;
    return id;
  }

  private newAnimal(def: AnimalDef, x: number, y: number, xp: number): number {
    const id = this.ecs.create(); if (id < 0) return -1;
    const t = this.T.cols, a = this.A.cols;
    t.x[id] = x; t.y[id] = y; t.vx[id] = t.vy[id] = 0; t.angle[id] = this.rng() * 6.28; t.radius[id] = def.radius;
    a.animal[id] = def.id; a.xp[id] = xp; a.hp[id] = def.maxHp; a.air[id] = a.heat[id] = a.thirst[id] = 100;
    a.abCd[id] = a.abT[id] = a.biteCd[id] = a.combat[id] = 0; a.flags[id] = 0; a.gen[id] = ++this.gen & 0xffff;
    a.inAngle[id] = 0; a.inMag[id] = 0; a.inAb[id] = 0;
    this.isBot[id] = 0; this.duelOpp[id] = -1;
    this.ecs.add(id, this.T, this.A);
    return id;
  }

  spawnBot(biome: number): boolean {
    const line = BIOME_LINE[biome];
    const pool = this.db.animals.filter(a => a.line === line && a.tier <= 5);
    const startTier = Math.min(...pool.map(p => p.tier));
    const weights = pool.map(p => 1 / Math.pow(p.tier - startTier + 1, 1.6));
    let r = this.rng() * weights.reduce((s, w) => s + w, 0), def = pool[0];
    for (let i = 0; i < pool.length; i++) { r -= weights[i]; if (r <= 0) { def = pool[i]; break; } }
    const water = def.aquatic ? true : false;
    const pt = this.world.randomPoint(this.rng, biome, water) ?? (water ? this.world.randomPoint(this.rng, -1, true) : null);
    if (!pt) return false;
    const id = this.newAnimal(def, pt.x, pt.y, def.xpRequired);
    if (id < 0) return false;
    this.isBot[id] = 1; this.A.cols.flags[id] |= EntityFlag.Bot;
    this.names[id] = "";
    this.brains.set(id, { homeX: pt.x, homeY: pt.y, tx: pt.x, ty: pt.y, next: 0, line });
    this.botCount[biome]++;
    return true;
  }

  join(s: Session): void {
    const start = this.db.startAnimals[0];
    // spawn on dry land in the land biome, away from the lethal edges
    const pt = process.env.TEST_SPAWN_CENTER
      ? { x: CFG.worldSize / 2 + this.rng() * 60, y: CFG.worldSize / 2 + this.rng() * 60 }
      : this.world.randomPoint(this.rng, Biome.Land, false) ?? { x: CFG.worldSize / 2, y: CFG.worldSize / 2 };
    const id = this.newAnimal(start, pt.x, pt.y, 0);
    if (id < 0) { s.send(P.encodeEvent(P.Evt.Kick, 0, 0, "server full")); s.close(); return; }
    s.id = id; s.alive = true; s.known.clear(); s.bornTick = this.tick; s.kills = 0; s.duel = null; s.lastSeq = 0;
    this.names[id] = s.name;
    this.sessions.set(id, s);
    s.send(P.encodeWelcome(id, this.seed));
  }

  leave(s: Session): void {
    if (!s.alive) return;
    this.endDuelFor(s.id, s.id === -1 ? -1 : this.duelOpp[s.id]);
    this.sessions.delete(s.id);
    this.removeAnimal(s.id);
    s.alive = false;
  }

  private removeAnimal(id: number) {
    if (this.isBot[id]) {
      const b = this.brains.get(id);
      if (b) { const bi = BIOME_LINE.indexOf(b.line); this.botCount[bi]--; this.pendingRespawn.push({ at: this.tick + 90, biome: bi }); }
      this.brains.delete(id);
    }
    this.ecs.destroy(id); this.names[id] = "";
  }

  // ---------- input ----------
  setInput(s: Session, seq: number, angle: number, mag: number, ability: boolean) {
    if (!s.alive) return;
    const a = this.A.cols;
    s.lastSeq = seq;
    if (this.duelCountingDown(s.id)) { a.inMag[s.id] = 0; return; }
    a.inAngle[s.id] = angle; a.inMag[s.id] = mag; a.inAb[s.id] = ability ? 1 : 0;
  }

  evolve(s: Session, animalId: number) {
    if (!s.alive) return;
    const a = this.A.cols, id = s.id, cur = this.def(id);
    const tgt = this.db.byId[animalId];
    if (!tgt || !cur.evolvesTo.includes(animalId) || a.xp[id] < tgt.xpRequired) return; // server validates everything
    a.animal[id] = tgt.id; this.T.cols.radius[id] = tgt.radius; a.hp[id] = tgt.maxHp; a.gen[id] = ++this.gen & 0xffff;
    a.abCd[id] = 0; a.abT[id] = 0;
    s.send(P.encodeEvent(P.Evt.Evolved, tgt.id));
  }

  // ---------- duels ----------
  private duelCountingDown(id: number) {
    return this.duels.some(d => !d.active && (d.a === id || d.b === id));
  }
  duelMsg(s: Session, target: number, act: P.DuelAct) {
    if (!s.alive) return;
    if (act === P.DuelAct.Request) {
      const o = this.sessions.get(target);
      if (!o || o === s || s.duel || o.duel) return;
      const t = this.T.cols;
      if (Math.hypot(t.x[s.id] - t.x[o.id], t.y[s.id] - t.y[o.id]) > 900) return;
      o.duelReq = { from: s.id, expires: this.tick + CFG.tickRate * 15 };
      o.send(P.encodeEvent(P.Evt.DuelRequest, s.id, 0, s.name));
    } else if (act === P.DuelAct.Accept) {
      const r = s.duelReq; s.duelReq = null;
      const o = r && r.expires > this.tick ? this.sessions.get(target) : undefined;
      if (!r || r.from !== target || !o || o.duel || s.duel) return;
      this.startDuel(o, s);
    } else s.duelReq = null;
  }
  private startDuel(a: Session, b: Session) {
    const t = this.T.cols, A = this.A.cols;
    for (const [s, off] of [[a, -150], [b, 150]] as const) {
      this.duelSave.set(s.id, { x: t.x[s.id], y: t.y[s.id] });
      t.x[s.id] = this.arena.x + off; t.y[s.id] = this.arena.y; t.vx[s.id] = t.vy[s.id] = 0;
      A.hp[s.id] = this.def(s.id).maxHp; A.air[s.id] = A.heat[s.id] = A.thirst[s.id] = 100; A.flags[s.id] |= EntityFlag.Dueling;
      s.duel = { opp: s === a ? b.id : a.id };
    }
    this.duelOpp[a.id] = b.id; this.duelOpp[b.id] = a.id;
    this.duels.push({ a: a.id, b: b.id, startAt: this.tick + CFG.duelCountdown * CFG.tickRate, active: false, lastCount: CFG.duelCountdown + 1 });
  }
  private endDuelFor(id: number, opp: number, winner = -1) {
    const i = this.duels.findIndex(d => d.a === id || d.b === id);
    if (i < 0) return;
    this.duels.splice(i, 1);
    const A = this.A.cols, t = this.T.cols;
    for (const p of [id, opp]) {
      if (p < 0 || !this.ecs.alive[p]) continue;
      const s = this.sessions.get(p); if (!s) continue;
      const save = this.duelSave.get(p); this.duelSave.delete(p);
      if (save) { t.x[p] = save.x; t.y[p] = save.y; }
      t.vx[p] = t.vy[p] = 0; A.flags[p] &= ~EntityFlag.Dueling; this.duelOpp[p] = -1; s.duel = null;
      A.hp[p] = this.def(p).maxHp;
      if (winner >= 0) { s.send(P.encodeEvent(P.Evt.DuelEnd, winner)); if (p === winner) A.xp[p] += 50 * gainScale(this.def(p).tier); }
    }
  }

  // ---------- main tick ----------
  step() {
    const t0 = performance.now(), dt = 1 / CFG.tickRate;
    this.tick++;
    this.updateBots();
    this.updateAnimals(dt);
    this.rebuildGrid();
    this.interactions(dt);
    this.updateDuels();
    this.upkeep();
    if (this.tick % CFG.snapshotEvery === 0) this.sendSnapshots();
    if (this.tick % CFG.tickRate === 0) this.sendLeaderboard();
    this.tickMsAvg = this.tickMsAvg * 0.95 + (performance.now() - t0) * 0.05;
  }

  private updateAnimals(dt: number) {
    const t = this.T.cols, a = this.A.cols, mv = this.mv;
    this.ecs.each([this.T, this.A], id => {
      const def = this.def(id);
      const dueling = (a.flags[id] & EntityFlag.Dueling) !== 0;
      // ability
      if (a.abCd[id] > 0) a.abCd[id] = Math.max(0, a.abCd[id] - dt);
      if (a.abT[id] > 0) a.abT[id] = Math.max(0, a.abT[id] - dt);
      if (a.inAb[id] && def.ability && a.abCd[id] <= 0) {
        a.abCd[id] = def.ability.cooldown; a.abT[id] = def.ability.duration; this.onAbility(id, def);
      }
      a.inAb[id] = 0;
      const kind = def.ability?.kind, active = a.abT[id] > 0;
      let fl = a.flags[id] & (EntityFlag.Dueling | EntityFlag.Bot);
      if (active && kind === "sprint") fl |= EntityFlag.Boosting;
      if (active && kind === "dive") fl |= EntityFlag.Diving;
      if (active && kind === "harden") fl |= EntityFlag.Hardened;
      if (def.flies) fl |= EntityFlag.Flying;
      a.flags[id] = fl;
      // movement (shared code with client prediction)
      mv.x = t.x[id]; mv.y = t.y[id]; mv.vx = t.vx[id]; mv.vy = t.vy[id]; mv.angle = t.angle[id];
      stepMovement(mv, { angle: a.inAngle[id], mag: a.inMag[id], sprint: false }, def, this.world, dt,
        active && kind === "sprint", active && kind === "dive" ? 0.8 : active && kind === "harden" ? 0.6 : 1);
      if (dueling) {                                     // arena wall
        const dx = mv.x - this.arena.x, dy = mv.y - this.arena.y, d = Math.hypot(dx, dy);
        if (d > this.arena.r) { mv.x = this.arena.x + dx / d * this.arena.r; mv.y = this.arena.y + dy / d * this.arena.r; }
      }
      t.x[id] = mv.x; t.y[id] = mv.y; t.vx[id] = mv.vx; t.vy[id] = mv.vy; t.angle[id] = mv.angle;
      if (!dueling) this.survival(id, def, dt);
      if (a.combat[id] > 0) a.combat[id] -= dt;
      if (a.biteCd[id] > 0) a.biteCd[id] -= dt;
    });
  }

  /** water / oxygen / temperature / thirst / lava */
  private survival(id: number, def: AnimalDef, dt: number) {
    const t = this.T.cols, a = this.A.cols, w = this.world;
    const tile = w.tileAt(t.x[id], t.y[id]), biome = w.biomeAt(t.x[id], t.y[id]);
    const drain = CFG.meterDrainPerSec * dt, fill = CFG.meterRefillPerSec * dt;
    const airBad = !def.flies && ((def.aquatic && tile !== Tile.Water) || (!def.aquatic && tile === Tile.Water));
    a.air[id] = Math.max(0, Math.min(100, a.air[id] + (airBad ? -drain : fill)));
    const cold = biome === Biome.Arctic && !def.coldResistant;
    a.heat[id] = Math.max(0, Math.min(100, a.heat[id] + (cold ? -drain : fill)));
    const dry = biome === Biome.Desert && !def.desertAdapted && tile !== Tile.Water;
    a.thirst[id] = Math.max(0, Math.min(100, a.thirst[id] + (dry ? -drain * 0.7 : fill)));
    let dmg = 0;
    if (a.air[id] <= 0 || a.heat[id] <= 0 || a.thirst[id] <= 0) dmg += CFG.hazardDmgPerSec * def.maxHp * dt;
    if (tile === Tile.Lava && !def.fireproof && !def.flies) dmg += CFG.lavaDmgPerSec * def.maxHp * dt;
    if (dmg > 0) { a.hp[id] -= dmg; a.combat[id] = 3; }
    else if (a.combat[id] <= 0 && a.hp[id] < def.maxHp) a.hp[id] = Math.min(def.maxHp, a.hp[id] + def.maxHp * 0.015 * dt * 30 / 30);
    if (a.hp[id] <= 0) this.kill(id, -1);
  }

  private onAbility(id: number, def: AnimalDef) {
    if (def.ability!.kind !== "roar") return;
    const t = this.T.cols, a = this.A.cols, R = def.radius * 4;
    this.grid.query(t.x[id], t.y[id], R, o => {
      if (o === id || !this.ecs.alive[o] || !this.ecs.has(o, this.A) || (a.flags[o] & EntityFlag.Dueling)) return;
      const dx = t.x[o] - t.x[id], dy = t.y[o] - t.y[id], d = Math.hypot(dx, dy) || 1;
      if (d > R) return;
      t.vx[o] += dx / d * 520; t.vy[o] += dy / d * 520;
      a.hp[o] -= def.bite * 0.3; a.combat[o] = 3;
      if (a.hp[o] <= 0) this.kill(o, id);
    });
  }

  private rebuildGrid() {
    this.grid.clear();
    const t = this.T.cols;
    this.ecs.each([this.T], id => this.grid.insert(id, t.x[id], t.y[id]));
  }

  private interactions(dt: number) {
    const t = this.T.cols, a = this.A.cols, f = this.F.cols;
    this.ecs.each([this.T, this.A], id => {
      if (!this.ecs.alive[id]) return;
      const def = this.def(id), r = t.radius[id];
      const dueling = (a.flags[id] & EntityFlag.Dueling) !== 0;
      this.grid.query(t.x[id], t.y[id], r + 90, o => {
        if (o === id || !this.ecs.alive[o] || !this.ecs.alive[id]) return;
        const dx = t.x[o] - t.x[id], dy = t.y[o] - t.y[id], dist = Math.hypot(dx, dy);
        if (this.ecs.has(o, this.F)) {                           // food
          if (dueling || dist > r + t.radius[o] * 0.5) return;
          if ((a.flags[id] & EntityFlag.Diving) && !def.aquatic) return;
          const fd = this.db.foods[f.kind[o]];
          const eff = fd.plant ? (def.diet === "carnivore" ? 0.25 : 1) : (def.diet === "herbivore" ? 0 : 1);
          if (eff === 0) return;
          const gain = (fd.plant ? fd.xp * gainScale(def.tier) : f.xp[o]) * eff;
          a.xp[id] += gain;
          if (f.xp[o] === 0 && f.kind[o] !== MEAT) this.foodCount[this.world.biomeAt(t.x[o], t.y[o])]--;
          this.ecs.destroy(o);
          return;
        }
        if (!this.ecs.has(o, this.A)) return;
        // animal vs animal
        if (dist > r + t.radius[o] * 0.85) return;
        if (dueling || (a.flags[o] & EntityFlag.Dueling)) { if (this.duelOpp[id] !== o) return; }
        else if ((a.flags[id] & EntityFlag.Diving) !== (a.flags[o] & EntityFlag.Diving) && !def.aquatic) return;
        this.attack(id, o, def, dist, dx, dy, dueling);
      });
    });
  }

  /** attacker `id` acts on victim `o` (each ordered pair is evaluated once per tick, so mutual bites happen) */
  private attack(id: number, o: number, def: AnimalDef, dist: number, dx: number, dy: number, dueling: boolean) {
    const a = this.A.cols, t = this.T.cols;
    const od = this.def(o);
    if (!dueling && def.tier > od.tier) {
      const hardened = (a.flags[o] & EntityFlag.Hardened) !== 0;
      if (!(hardened && def.tier - od.tier <= 2)) { this.kill(o, id); return; }
    } else if (!dueling && def.tier < od.tier) return;
    if (a.biteCd[id] > 0) return;
    a.biteCd[id] = 0.5;
    const d = dist || 1, ux = dx / d, uy = dy / d;
    const facing = Math.cos(t.angle[id]) * ux + Math.sin(t.angle[id]) * uy;           // attacker faces victim
    const away = Math.cos(t.angle[o]) * ux + Math.sin(t.angle[o]) * uy;               // victim faces same way => back turned
    const tail = facing > 0.6 && away > 0.5 ? 1.5 : 1;
    let dmg = def.bite * tail * ((a.flags[o] & EntityFlag.Hardened) ? 0.3 : 1);
    if (!dueling && def.tier > od.tier) dmg *= 0.3;
    a.hp[o] -= dmg; a.combat[o] = 5; a.combat[id] = 5;
    t.vx[o] += ux * 260; t.vy[o] += uy * 260; t.vx[id] -= ux * 90; t.vy[id] -= uy * 90;   // knockback
    if (a.hp[o] <= 0) {
      if (dueling) { this.endDuelFor(o, id, id); return; }
      this.kill(o, id);
    }
  }

  kill(victim: number, killer: number) {
    if (!this.ecs.alive[victim] || (this.A.cols.flags[victim] & EntityFlag.Dueling)) return;
    const a = this.A.cols, t = this.T.cols, vd = this.def(victim);
    const vxp = a.xp[victim];
    if (killer >= 0 && this.ecs.alive[killer]) {
      const kd = this.def(killer);
      a.xp[killer] += vxp * 0.25 + 12 * gainScale(vd.tier);
      const ks = this.sessions.get(killer); if (ks) ks.kills++;
      if (kd.tier >= vd.tier) a.hp[killer] = Math.min(kd.maxHp, a.hp[killer] + kd.maxHp * 0.15);
    }
    const meat = Math.min(5, 1 + vd.tier);
    for (let i = 0; i < meat; i++) {
      const ang = this.rng() * 6.28, rr = t.radius[victim] * this.rng();
      const mid = this.spawnFood(Biome.Land, t.x[victim] + Math.cos(ang) * rr, t.y[victim] + Math.sin(ang) * rr, MEAT,
        (vd.tier <= 1 ? 6 : 10 * gainScale(vd.tier)) * 0.5);
      void mid;
    }
    const s = this.sessions.get(victim);
    if (s) {
      s.send(P.encodeEvent(P.Evt.Death, killer >= 0 ? killer : 0, 0, killer >= 0 ? this.names[killer] || this.def(killer).name : "the wild"));
      this.onPlayerDeath?.(s, killer, vxp, Math.round((this.tick - s.bornTick) / CFG.tickRate));
      this.sessions.delete(victim); s.alive = false;
    }
    this.removeAnimal(victim);
  }

  private updateDuels() {
    for (const d of [...this.duels]) {
      const A = this.A.cols;
      if (!this.ecs.alive[d.a] || !this.ecs.alive[d.b]) { this.endDuelFor(d.a, d.b, this.ecs.alive[d.a] ? d.a : d.b); continue; }
      if (!d.active) {
        const left = Math.ceil((d.startAt - this.tick) / CFG.tickRate);
        if (left < d.lastCount && left > 0) {
          d.lastCount = left;
          for (const p of [d.a, d.b]) this.sessions.get(p)?.send(P.encodeEvent(P.Evt.DuelCountdown, left));
        }
        if (this.tick >= d.startAt) { d.active = true; for (const p of [d.a, d.b]) this.sessions.get(p)?.send(P.encodeEvent(P.Evt.DuelStart)); }
      }
      void A;
    }
  }

  private upkeep() {
    const t = this.T.cols, a = this.A.cols, f = this.F.cols;
    // food: despawn meat, replenish plants
    this.ecs.each([this.T, this.F], id => {
      if (f.ttl[id] > 0 && (f.ttl[id] -= 1 / CFG.tickRate) <= 0) this.ecs.destroy(id);
    });
    for (let b = 0, n = 0; b < 5 && n < 8; b++) if (this.foodCount[b] < FOOD_TARGET[b]) { if (this.spawnFood(b) >= 0) n++; }
    for (let i = this.pendingRespawn.length - 1; i >= 0; i--) {
      const p = this.pendingRespawn[i];
      if (p.at <= this.tick) { this.pendingRespawn.splice(i, 1); this.spawnBot(p.biome); }
    }
    // bots auto-evolve; strikes decay; expire duel requests
    this.ecs.each([this.T, this.A], id => {
      if (!this.isBot[id] || this.tick % 30 !== id % 30) return;
      const def = this.def(id);
      const opts = def.evolvesTo.map(i => this.db.get(i)).filter(d => a.xp[id] >= d.xpRequired && d.line === def.line || (a.xp[id] >= d.xpRequired && def.tier <= 2));
      if (opts.length && def.tier < 6) {
        const n = opts.find(o => o.line === (this.brains.get(id)?.line)) ?? opts[this.rng() * opts.length | 0];
        a.animal[id] = n.id; t.radius[id] = n.radius; a.hp[id] = n.maxHp; a.gen[id] = ++this.gen & 0xffff;
      }
    });
  }

  // ---------- bots ----------
  private updateBots() {
    const t = this.T.cols, a = this.A.cols;
    for (const [id, br] of this.brains) {
      if (!this.ecs.alive[id]) continue;
      if (this.tick < br.next) continue;
      br.next = this.tick + 6 + (id % 5);
      const def = this.def(id), x = t.x[id], y = t.y[id];
      let threat = -1, td = 1e9, prey = -1, pd = 1e9, food = -1, fd = 1e9;
      this.grid.query(x, y, 520, o => {
        if (o === id || !this.ecs.alive[o]) return;
        const d = Math.hypot(t.x[o] - x, t.y[o] - y);
        if (this.ecs.has(o, this.A)) {
          if (a.flags[o] & EntityFlag.Dueling) return;
          const od = this.def(o);
          if (od.tier > def.tier && d < td && !(od.aquatic && !def.aquatic && !this.world.isWater(x, y))) { td = d; threat = o; }
          else if (od.tier < def.tier && d < pd && def.diet !== "herbivore" && !(a.flags[o] & EntityFlag.Diving)) { pd = d; prey = o; }
        } else if (d < fd) {
          const k = this.db.foods[this.F.cols.kind[o]];
          if (k.plant ? def.diet !== "carnivore" : def.diet !== "herbivore") { fd = d; food = o; }
        }
      });
      let ang = a.inAngle[id], mag = 0.5;
      const meterLow = Math.min(a.air[id], a.heat[id], a.thirst[id]) < 45;
      if (meterLow) { ang = Math.atan2(br.homeY - y, br.homeX - x); mag = 1; }
      else if (threat >= 0 && td < 380) {
        ang = Math.atan2(y - t.y[threat], x - t.x[threat]); mag = 1;
        if (td < 220) a.inAb[id] = 1;
      } else if (prey >= 0 && pd < 420) {
        ang = Math.atan2(t.y[prey] - y, t.x[prey] - x); mag = 1; if (pd < 200) a.inAb[id] = 1;
      } else if (food >= 0) { ang = Math.atan2(t.y[food] - y, t.x[food] - x); mag = 0.8; }
      else {
        if (Math.hypot(br.tx - x, br.ty - y) < 80 || this.rng() < 0.03) {
          const ang0 = this.rng() * 6.28, r = 150 + this.rng() * 500;
          br.tx = Math.min(CFG.worldSize - 50, Math.max(50, br.homeX + Math.cos(ang0) * r));
          br.ty = Math.min(CFG.worldSize - 50, Math.max(50, br.homeY + Math.sin(ang0) * r));
        }
        ang = Math.atan2(br.ty - y, br.tx - x); mag = 0.45;
      }
      a.inAngle[id] = ang; a.inMag[id] = mag;
    }
  }

  // ---------- replication ----------
  private sendSnapshots() {
    const t = this.T.cols, a = this.A.cols, f = this.F.cols;
    const vis: number[] = [];
    for (const s of this.sessions.values()) {
      const id = s.id, def = this.def(id);
      vis.length = 0;
      const dueling = (a.flags[id] & EntityFlag.Dueling) !== 0;
      this.grid.query(t.x[id], t.y[id], CFG.interestRadius, o => {
        if (!this.ecs.alive[o]) return;
        const dx = t.x[o] - t.x[id], dy = t.y[o] - t.y[id];
        if (dx * dx + dy * dy > CFG.interestRadius * CFG.interestRadius) return;
        if (this.ecs.has(o, this.A) && (a.flags[o] & EntityFlag.Diving) && o !== id && !def.aquatic && this.duelOpp[id] !== o) return; // hidden while diving
        vis.push(o);
      });
      void dueling;
      const self = {
        x: t.x[id], y: t.y[id], xp: a.xp[id], hp: Math.max(0, a.hp[id]), maxHp: def.maxHp, air: a.air[id], heat: a.heat[id], thirst: a.thirst[id],
        abilityCd: def.ability ? a.abCd[id] / def.ability.cooldown : 0, abilityActive: a.abT[id] > 0, animalId: def.id,
      };
      for (const o of vis) {                               // announce names/types of newly visible animals
        if (!this.ecs.has(o, this.A)) continue;
        const g = a.gen[o] | (a.animal[o] << 16);
        if (s.known.get(o) !== g) { s.known.set(o, g); s.send(P.encodeInfo(o, a.animal[o], this.names[o] || (this.isBot[o] ? this.def(o).name : ""))); }
      }
      if (s.known.size > 600) { const vs = new Set(vis); for (const k of s.known.keys()) if (!vs.has(k)) s.known.delete(k); }
      this.snap.begin(this.tick, s.lastSeq, self, vis.length);
      for (const o of vis) {
        if (this.ecs.has(o, this.A)) {
          const od = this.def(o);
          this.snap.entity(o, EntityKind.Animal, a.animal[o], t.x[o], t.y[o], t.angle[o], Math.max(0, a.hp[o] / od.maxHp), a.flags[o]);
        } else this.snap.entity(o, EntityKind.Food, f.kind[o], t.x[o], t.y[o], 0, 1, 0);
      }
      s.send(this.snap.finish());
    }
  }

  private sendLeaderboard() {
    if (!this.sessions.size) return;
    const a = this.A.cols, rows: { id: number; name: string; xp: number }[] = [];
    this.ecs.each([this.A], id => rows.push({ id, name: this.names[id] || this.def(id).name, xp: a.xp[id] }));
    rows.sort((x, y) => y.xp - x.xp);
    const msg = P.encodeLeaderboard(rows.slice(0, 10));
    for (const s of this.sessions.values()) s.send(msg);
  }

  topScores(n = 10) {
    const a = this.A.cols, rows: { id: number; name: string; xp: number }[] = [];
    this.ecs.each([this.A], id => rows.push({ id, name: this.names[id] || this.def(id).name, xp: Math.floor(a.xp[id]) }));
    return rows.sort((x, y) => y.xp - x.xp).slice(0, n);
  }
}
