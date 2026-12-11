// Versioned compact binary protocol. All decoders validate ranges and throw ProtocolError.
import { BinaryReader, BinaryWriter, ProtocolError } from "../serialization/binary";
import { CFG } from "../configurations/game";

export const PROTOCOL_VERSION = 1;

export const enum C { Join = 1, Input = 2, Evolve = 3, Duel = 4, Ping = 5 }
export const enum S { Welcome = 1, Snapshot = 2, Event = 3, Leaderboard = 4, Pong = 5, Info = 6 }
export const enum Evt { Death = 0, Evolved = 1, DuelRequest = 2, DuelCountdown = 3, DuelStart = 4, DuelEnd = 5, Kick = 6, Notice = 7 }
export const enum DuelAct { Request = 0, Accept = 1, Decline = 2 }

const TAU = Math.PI * 2;
export const q16 = (v: number, max: number) => Math.max(0, Math.min(65535, Math.round((v / max) * 65535)));
export const dq16 = (v: number, max: number) => (v / 65535) * max;
export const encAngle = (a: number) => Math.round((((a % TAU) + TAU) % TAU) / TAU * 65535);
export const decAngle = (v: number) => (v / 65535) * TAU;

// ---------- client -> server ----------
export type ClientMsg =
  | { t: C.Join; name: string; token: string }
  | { t: C.Input; seq: number; angle: number; mag: number; ability: boolean }
  | { t: C.Evolve; animalId: number }
  | { t: C.Duel; target: number; act: DuelAct }
  | { t: C.Ping; ts: number };

export function encodeJoin(name: string, token: string) {
  return new BinaryWriter(64).u8(C.Join).u8(PROTOCOL_VERSION).str(name, 48).str(token, 128).finish();
}
export function encodeInput(seq: number, angle: number, mag: number, ability: boolean) {
  return new BinaryWriter(8).u8(C.Input).u16(seq & 0xffff).u16(encAngle(angle))
    .u8(Math.round(Math.max(0, Math.min(1, mag)) * 255)).u8(ability ? 1 : 0).finish();
}
export const encodeEvolve = (id: number) => new BinaryWriter(4).u8(C.Evolve).u8(id).finish();
export const encodeDuel = (target: number, act: DuelAct) => new BinaryWriter(4).u8(C.Duel).u16(target).u8(act).finish();
export const encodePing = (ts: number) => new BinaryWriter(8).u8(C.Ping).u32(ts).finish();

export function decodeClient(buf: Uint8Array): ClientMsg {
  if (buf.length < 1 || buf.length > 256) throw new ProtocolError("bad length");
  const r = new BinaryReader(buf);
  const t = r.u8();
  switch (t) {
    case C.Join: {
      const v = r.u8();
      if (v !== PROTOCOL_VERSION) throw new ProtocolError("protocol version mismatch");
      return { t, name: r.str(48), token: r.str(128) };
    }
    case C.Input: {
      const seq = r.u16(), angle = decAngle(r.u16()), mag = r.u8() / 255, fl = r.u8();
      if (fl > 1) throw new ProtocolError("bad flags");
      return { t, seq, angle, mag, ability: fl === 1 };
    }
    case C.Evolve: return { t, animalId: r.u8() };
    case C.Duel: {
      const target = r.u16(), act = r.u8();
      if (act > 2) throw new ProtocolError("bad duel action");
      return { t, target, act };
    }
    case C.Ping: return { t, ts: r.u32() };
    default: throw new ProtocolError("unknown opcode " + t);
  }
}

// ---------- server -> client ----------
export interface SelfState {
  x: number; y: number; xp: number; hp: number; maxHp: number; air: number; heat: number; thirst: number;
  abilityCd: number; abilityActive: boolean; animalId: number;
}
export interface EntityState { id: number; kind: number; type: number; x: number; y: number; angle: number; hp: number; flags: number }
export interface Snapshot { tick: number; ack: number; self: SelfState; ents: EntityState[] }
export type ServerMsg =
  | { t: S.Welcome; selfId: number; seed: number; world: number; tickRate: number }
  | ({ t: S.Snapshot } & Snapshot)
  | { t: S.Event; evt: number; a: number; b: number; text: string }
  | { t: S.Leaderboard; rows: { id: number; name: string; xp: number }[] }
  | { t: S.Pong; ts: number }
  | { t: S.Info; id: number; animalId: number; name: string };

export const encodeWelcome = (selfId: number, seed: number) =>
  new BinaryWriter(16).u8(S.Welcome).u8(PROTOCOL_VERSION).u16(selfId).u32(seed).u16(CFG.worldSize).u8(CFG.tickRate).finish();
export const encodeEvent = (evt: number, a = 0, b = 0, text = "") =>
  new BinaryWriter(32).u8(S.Event).u8(evt).u16(a).u16(b).str(text, 80).finish();
export const encodePong = (ts: number) => new BinaryWriter(8).u8(S.Pong).u32(ts).finish();
export const encodeInfo = (id: number, animalId: number, name: string) =>
  new BinaryWriter(32).u8(S.Info).u16(id).u8(animalId).str(name, 32).finish();
export function encodeLeaderboard(rows: { id: number; name: string; xp: number }[]) {
  const w = new BinaryWriter(128).u8(S.Leaderboard).u8(rows.length);
  for (const r of rows) w.u16(r.id).str(r.name, 32).u32(r.xp);
  return w.finish();
}

/** Snapshot writer reuses one growable buffer; caller sends the returned copy. */
export class SnapshotWriter {
  private w = new BinaryWriter(4096);
  begin(tick: number, ack: number, s: SelfState, count: number) {
    const w = this.w.reset();
    w.u8(S.Snapshot).u32(tick).u16(ack).f32(s.x).f32(s.y).u32(Math.floor(s.xp)).u16(Math.round(s.hp)).u16(Math.round(s.maxHp))
      .u8(Math.round(s.air)).u8(Math.round(s.heat)).u8(Math.round(s.thirst))
      .u8(Math.round(Math.max(0, Math.min(1, s.abilityCd)) * 255)).u8(s.abilityActive ? 1 : 0).u8(s.animalId).u16(count);
  }
  entity(id: number, kind: number, type: number, x: number, y: number, angle: number, hpPct: number, flags: number) {
    this.w.u16(id).u8(kind).u8(type).u16(q16(x, CFG.worldSize)).u16(q16(y, CFG.worldSize))
      .u8(Math.round((((angle % 6.2832) + 6.2832) % 6.2832) / 6.2832 * 255)).u8(Math.round(hpPct * 255)).u8(flags);
  }
  finish() { return this.w.finish(); }
}

export function decodeServer(buf: Uint8Array): ServerMsg {
  const r = new BinaryReader(buf);
  const t = r.u8();
  switch (t) {
    case S.Welcome: {
      const v = r.u8(); if (v !== PROTOCOL_VERSION) throw new ProtocolError("version mismatch");
      return { t, selfId: r.u16(), seed: r.u32(), world: r.u16(), tickRate: r.u8() };
    }
    case S.Snapshot: {
      const tick = r.u32(), ack = r.u16();
      const self: SelfState = {
        x: r.f32(), y: r.f32(), xp: r.u32(), hp: r.u16(), maxHp: r.u16(), air: r.u8(), heat: r.u8(), thirst: r.u8(),
        abilityCd: r.u8() / 255, abilityActive: r.u8() === 1, animalId: r.u8(),
      };
      const n = r.u16();
      if (n * 11 > r.remaining) throw new ProtocolError("bad entity count");
      const ents: EntityState[] = new Array(n);
      for (let i = 0; i < n; i++) {
        ents[i] = { id: r.u16(), kind: r.u8(), type: r.u8(), x: dq16(r.u16(), CFG.worldSize), y: dq16(r.u16(), CFG.worldSize),
          angle: r.u8() / 255 * Math.PI * 2, hp: r.u8() / 255, flags: r.u8() };
      }
      return { t, tick, ack, self, ents };
    }
    case S.Event: return { t, evt: r.u8(), a: r.u16(), b: r.u16(), text: r.str(80) };
    case S.Leaderboard: {
      const n = r.u8(), rows = [];
      for (let i = 0; i < n; i++) rows.push({ id: r.u16(), name: r.str(32), xp: r.u32() });
      return { t, rows };
    }
    case S.Pong: return { t, ts: r.u32() };
    case S.Info: return { t, id: r.u16(), animalId: r.u8(), name: r.str(32) };
    default: throw new ProtocolError("unknown server opcode " + t);
  }
}
