// Seeded procedural world generation, shared by client and server (same seed => same world).
import { Biome } from "../../shared/types";
import { CFG } from "../../shared/configurations/game";

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x: number, y: number, s: number) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function smooth(t: number) { return t * t * (3 - 2 * t); }
/** value noise, fractal (3 octaves) in 0..1 */
export function fbm(x: number, y: number, seed: number) {
  let amp = 0.55, freq = 1, sum = 0, norm = 0;
  for (let o = 0; o < 3; o++) {
    const fx = x * freq, fy = y * freq, ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = smooth(fx - ix), ty = smooth(fy - iy);
    const a = hash2(ix, iy, seed + o), b = hash2(ix + 1, iy, seed + o);
    const c = hash2(ix, iy + 1, seed + o), d = hash2(ix + 1, iy + 1, seed + o);
    sum += amp * (a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty);
    norm += amp; amp *= 0.5; freq *= 2;
  }
  return sum / norm;
}

export const enum Tile { Water = 0, Ground = 1, Lava = 2 }

export class WorldMap {
  readonly n: number;
  readonly biome: Uint8Array;
  readonly kind: Uint8Array; // Tile
  constructor(readonly seed: number, readonly size = CFG.worldSize, readonly tile = CFG.tileSize) {
    this.n = Math.floor(size / tile);
    this.biome = new Uint8Array(this.n * this.n);
    this.kind = new Uint8Array(this.n * this.n);
    this.generate();
  }
  private generate() {
    const { n, seed } = this;
    for (let ty = 0; ty < n; ty++) for (let tx = 0; tx < n; tx++) {
      const u = (tx / n) * 2 - 1, v = (ty / n) * 2 - 1;          // -1..1
      const nz = fbm(tx * 0.06, ty * 0.06, seed);
      const nz2 = fbm(tx * 0.11 + 50, ty * 0.11 + 50, seed ^ 0x9e37);
      const mask = 1 - Math.hypot(u, v) * 0.95 + (nz - 0.5) * 0.5; // island shape
      let b: Biome, k: Tile = Tile.Ground;
      if (mask < 0.16) { b = Biome.Ocean; k = Tile.Water; }
      else if (v < -0.42 + (nz2 - 0.5) * 0.3) b = Biome.Arctic;
      else if (v > 0.28 + (nz2 - 0.5) * 0.3) b = u >= (nz - 0.5) * 0.3 ? Biome.Desert : Biome.Volcano;
      else b = Biome.Land;
      if (b !== Biome.Ocean) {
        // ponds / lakes (keep them out of the very middle so spawn is dry)
        const lake = fbm(tx * 0.09 + 200, ty * 0.09 + 200, seed ^ 0x51ed);
        if (lake > 0.7 && Math.hypot(u, v) > 0.12) { k = Tile.Water; }
        else if (b === Biome.Volcano && lake < 0.33 && nz2 > 0.5) k = Tile.Lava;
      }
      this.biome[ty * n + tx] = b;
      this.kind[ty * n + tx] = k;
    }
  }
  idx(x: number, y: number) {
    const tx = Math.min(this.n - 1, Math.max(0, (x / this.tile) | 0));
    const ty = Math.min(this.n - 1, Math.max(0, (y / this.tile) | 0));
    return ty * this.n + tx;
  }
  biomeAt(x: number, y: number): Biome { return this.biome[this.idx(x, y)] as Biome; }
  tileAt(x: number, y: number): Tile { return this.kind[this.idx(x, y)] as Tile; }
  isWater(x: number, y: number) { return this.kind[this.idx(x, y)] === Tile.Water; }
  /** random dry-ish point of a biome; used by the spawner */
  randomPoint(rng: () => number, biome: Biome | -1, wantWater = false): { x: number; y: number } | null {
    for (let i = 0; i < 60; i++) {
      const x = rng() * this.size, y = rng() * this.size, j = this.idx(x, y);
      if (biome >= 0 && this.biome[j] !== biome) continue;
      const w = this.kind[j] === Tile.Water;
      if (w !== wantWater || this.kind[j] === Tile.Lava && !wantWater && biome !== Biome.Volcano) continue;
      return { x, y };
    }
    return null;
  }
}
