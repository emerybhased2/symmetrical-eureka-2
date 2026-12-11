// Shared movement step: identical code runs on the server (authority) and client (prediction).
import { CFG } from "../../shared/configurations/game";
import { Biome } from "../../shared/types";
import type { AnimalDef } from "../../shared/types";
import { Tile, type WorldMap } from "./world";

export interface Mover { x: number; y: number; vx: number; vy: number; angle: number }
export interface MoveInput { angle: number; mag: number; sprint: boolean }  // mag 0..1

export function terrainSpeedMul(a: AnimalDef, world: WorldMap, x: number, y: number): number {
  if (a.flies) return 1.05;
  const k = world.tileAt(x, y);
  if (k === Tile.Water) return a.aquatic ? 1.1 : 0.55;           // swimming
  if (a.aquatic) return 0.4;                                       // flopping on land
  if (k === Tile.Lava) return 0.8;
  if (world.biomeAt(x, y) === Biome.Desert && !a.desertAdapted) return 0.92;
  return 1;
}

export function stepMovement(m: Mover, inp: MoveInput, a: AnimalDef, world: WorldMap, dt: number, sprintActive: boolean, speedBoost = 1) {
  const mul = terrainSpeedMul(a, world, m.x, m.y) * (sprintActive ? CFG.sprintMul : 1) * speedBoost;
  const max = a.speed * mul;
  const mag = inp.mag < 0.08 ? 0 : Math.min(1, inp.mag);
  const tx = Math.cos(inp.angle) * max * mag, ty = Math.sin(inp.angle) * max * mag;
  const k = Math.min(1, CFG.accel * dt);
  m.vx += (tx - m.vx) * k; m.vy += (ty - m.vy) * k;
  m.x += m.vx * dt; m.y += m.vy * dt;
  const r = a.radius, S = world.size;
  if (m.x < r) { m.x = r; m.vx = 0; } else if (m.x > S - r) { m.x = S - r; m.vx = 0; }
  if (m.y < r) { m.y = r; m.vy = 0; } else if (m.y > S - r) { m.y = S - r; m.vy = 0; }
  if (mag > 0) {                                   // turn toward heading, rate-limited
    let d = inp.angle - m.angle;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    const maxT = CFG.turnRate * dt;
    m.angle += Math.max(-maxT, Math.min(maxT, d));
  }
}
