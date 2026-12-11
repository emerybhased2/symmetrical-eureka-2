import { test, expect } from "bun:test";
import * as P from "../shared/protocols/protocol";
import { WorldMap } from "../engine/simulation/world";
import { SpatialGrid } from "../engine/physics/grid";
import { ECS } from "../engine/ecs/world";
import { ProtocolError } from "../shared/serialization/binary";

test("input roundtrip", () => {
  const m: any = P.decodeClient(P.encodeInput(70000, 1.234, 0.5, true));
  expect(m.seq).toBe(70000 & 0xffff);
  expect(Math.abs(m.angle - 1.234)).toBeLessThan(0.001);
  expect(Math.abs(m.mag - 0.5)).toBeLessThan(0.01);
  expect(m.ability).toBe(true);
});
test("rejects garbage", () => {
  expect(() => P.decodeClient(new Uint8Array([99]))).toThrow(ProtocolError);
  expect(() => P.decodeClient(new Uint8Array([2, 1]))).toThrow(ProtocolError);
  expect(() => P.decodeClient(new Uint8Array([2, 0, 0, 0, 0, 0, 7]))).toThrow(ProtocolError);
  expect(() => P.decodeClient(new Uint8Array(300))).toThrow(ProtocolError);
  expect(() => P.decodeClient(P.encodeJoin("x", "").map((b, i) => (i === 1 ? 9 : b)))).toThrow(/version/);
});
test("snapshot roundtrip", () => {
  const w = new P.SnapshotWriter();
  w.begin(12, 5, { x: 100.5, y: 200.25, xp: 345, hp: 40, maxHp: 50, air: 80, heat: 90, thirst: 70, abilityCd: 0.5, abilityActive: true, animalId: 3 }, 2);
  w.entity(7, 0, 3, 1500, 3000, 1, 0.5, 1); w.entity(9, 1, 0, 10, 5990, 0, 1, 0);
  const m: any = P.decodeServer(w.finish());
  expect(m.tick).toBe(12); expect(m.self.xp).toBe(345); expect(m.ents.length).toBe(2);
  expect(Math.abs(m.ents[0].x - 1500)).toBeLessThan(0.2); expect(m.ents[1].id).toBe(9);
});
test("world is deterministic and has all five biomes", () => {
  const a = new WorldMap(1234), b = new WorldMap(1234);
  expect(Buffer.compare(Buffer.from(a.biome), Buffer.from(b.biome))).toBe(0);
  const seen = new Set(a.biome);
  for (let i = 0; i < 5; i++) expect(seen.has(i)).toBe(true);
});
test("grid + ecs", () => {
  const g = new SpatialGrid(1000, 100, 16); g.insert(3, 150, 150); g.insert(4, 900, 900);
  const f: number[] = []; g.query(160, 160, 50, id => f.push(id)); expect(f).toEqual([3]);
  const e = new ECS(4); const a = e.create(); e.destroy(a); expect(e.create()).toBe(a);
});
