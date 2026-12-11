// Client game state: snapshot interpolation for remote entities + prediction/reconciliation for the local player.
import { stepMovement, type Mover } from "../../../engine/simulation/movement";
import { WorldMap } from "../../../engine/simulation/world";
import { CFG } from "../../../shared/configurations/game";
import { DB } from "../animals/db";
import type { SelfState } from "../../../shared/protocols/protocol";

export interface Pt { t: number; x: number; y: number; a: number; hp: number; flags: number; type: number }
export interface Ent { id: number; kind: number; pts: Pt[]; name: string; type: number }
export const RENDER_DELAY = 110;

export class GameState {
  world!: WorldMap; selfId = -1;
  ents = new Map<number, Ent>();
  names = new Map<number, { name: string; animalId: number }>();
  self: SelfState | null = null;
  me: Mover = { x: 3000, y: 3000, vx: 0, vy: 0, angle: 0 };
  hist: { seq: number; angle: number; mag: number; boost: number }[] = [];
  seq = 0;
  private offset: number | null = null;
  lastSnapAt = 0; pingMs = 0; tick = 0;

  welcome(seed: number, selfId: number) { this.world = new WorldMap(seed); this.selfId = selfId; this.ents.clear(); this.hist = []; this.offset = null; this.self = null; }

  /** speed multiplier for the active ability (mirrors server) */
  boost(): number {
    const s = this.self; if (!s) return 1;
    const kind = DB.get(s.animalId).ability?.kind;
    return s.abilityActive ? (kind === "dive" ? 0.8 : kind === "harden" ? 0.6 : 1) : 1;
  }
  sprinting() { return !!this.self?.abilityActive && DB.get(this.self.animalId).ability?.kind === "sprint"; }

  /** one fixed 30 Hz prediction step; returns the input seq to send */
  predict(angle: number, mag: number): number {
    if (!this.self) return 0;
    const dt = 1 / CFG.tickRate, def = DB.get(this.self.animalId);
    this.seq = (this.seq + 1) & 0xffff;
    this.hist.push({ seq: this.seq, angle, mag, boost: this.boost() });
    stepMovement(this.me, { angle, mag, sprint: false }, def, this.world, dt, this.sprinting(), this.boost());
    if (this.hist.length > 90) this.hist.shift();
    return this.seq;
  }

  onSnapshot(tick: number, ack: number, self: SelfState, buf: Float32Array, now: number) {
    const first = this.self === null;
    this.self = self; this.tick = tick; this.lastSnapAt = now;
    const st = tick * 1000 / CFG.tickRate, d = now - st;
    this.offset = this.offset === null ? d : Math.min(this.offset + 0.5, this.offset * 0.98 + d * 0.02 + 0);
    const t = st + this.offset;
    // reconcile: start from authoritative state, replay inputs the server hasn't processed yet
    const def = DB.get(self.animalId);
    const rec: Mover = { x: self.x, y: self.y, vx: this.me.vx, vy: this.me.vy, angle: this.me.angle };
    const diff = (a: number, b: number) => ((a - b) & 0xffff);
    this.hist = this.hist.filter(h => diff(h.seq, ack) !== 0 && diff(h.seq, ack) < 0x8000);
    for (const h of this.hist) stepMovement(rec, { angle: h.angle, mag: h.mag, sprint: false }, def, this.world, 1 / CFG.tickRate, !!self.abilityActive && def.ability?.kind === "sprint", h.boost);
    const err = Math.hypot(rec.x - this.me.x, rec.y - this.me.y);
    if (first || err > 250) { this.me.x = rec.x; this.me.y = rec.y; this.me.vx = 0; this.me.vy = 0; }
    else { this.me.x += (rec.x - this.me.x) * 0.2; this.me.y += (rec.y - this.me.y) * 0.2; }
    // remote entities
    const seen = new Set<number>();
    for (let i = 0; i < buf.length; i += 8) {
      const id = buf[i]; seen.add(id);
      let e = this.ents.get(id);
      if (!e) { e = { id, kind: buf[i + 1], pts: [], name: "", type: buf[i + 2] }; this.ents.set(id, e); }
      e.type = buf[i + 2];
      e.pts.push({ t, x: buf[i + 3], y: buf[i + 4], a: buf[i + 5], hp: buf[i + 6], flags: buf[i + 7], type: buf[i + 2] });
      if (e.pts.length > 4) e.pts.shift();
    }
    for (const id of this.ents.keys()) if (!seen.has(id)) this.ents.delete(id);
  }

  /** interpolated pose of an entity at render time */
  pose(e: Ent, now: number): Pt | null {
    const p = e.pts; if (!p.length || this.offset === null) return null;
    const rt = now - RENDER_DELAY - this.offset;
    if (p.length === 1 || rt <= p[0].t) return p[0];
    for (let i = p.length - 1; i > 0; i--) {
      if (rt >= p[i - 1].t) {
        const a = p[i - 1], b = p[i];
        if (rt >= b.t) return b;                                // no newer data yet: hold (no extrapolation)
        const f = (rt - a.t) / (b.t - a.t);
        let da = b.a - a.a; da = Math.atan2(Math.sin(da), Math.cos(da));
        return { t: rt, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, a: a.a + da * f, hp: b.hp, flags: b.flags, type: b.type };
      }
    }
    return p[0];
  }
}
