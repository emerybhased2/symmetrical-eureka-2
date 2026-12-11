// WebGL2 renderer (terrain texture + instanced SDF sprites, one draw call each) with a Canvas2D fallback.
// Optional fetched sprites (assets/index.json) are drawn on the overlay canvas.
import { TERRAIN_VS, TERRAIN_FS, SPRITE_VS, SPRITE_FS } from "../shaders/glsl";
import { Biome } from "../../../shared/types";
import { Tile, type WorldMap } from "../../../engine/simulation/world";
import { CFG } from "../../../shared/configurations/game";

export interface Drawable { x: number; y: number; r: number; angle: number; rgb: [number, number, number]; alpha: number; flags: number; kind: number; sprite?: HTMLImageElement | null }
export interface Label { x: number; y: number; r: number; text: string; hp: number }
export interface View { x: number; y: number; scale: number; w: number; h: number }

const BIOME_RGB: Record<number, [number, number, number]> = { [Biome.Ocean]: [38, 98, 168], [Biome.Land]: [104, 168, 78], [Biome.Arctic]: [214, 232, 242], [Biome.Desert]: [226, 196, 120], [Biome.Volcano]: [96, 62, 58] };
const WATER_RGB: Record<number, [number, number, number]> = { [Biome.Ocean]: [38, 98, 168], [Biome.Land]: [70, 140, 200], [Biome.Arctic]: [150, 200, 230], [Biome.Desert]: [90, 170, 190], [Biome.Volcano]: [60, 100, 140] };

export function terrainImage(world: WorldMap): ImageData {
  const n = world.n, img = new ImageData(n, n);
  for (let i = 0; i < n * n; i++) {
    const b = world.biome[i], k = world.kind[i];
    const c = k === Tile.Water ? WATER_RGB[b] : k === Tile.Lava ? [235, 90, 20] : BIOME_RGB[b];
    img.data[i * 4] = c[0]; img.data[i * 4 + 1] = c[1]; img.data[i * 4 + 2] = c[2]; img.data[i * 4 + 3] = 255;
  }
  return img;
}

export interface Renderer {
  kind: "webgl2" | "canvas2d";
  resize(w: number, h: number, dpr: number): void;
  setWorld(world: WorldMap): void;
  frame(v: View, items: Drawable[], labels: Label[]): void;
}

function compile(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const mk = (t: number, s: string) => { const sh = gl.createShader(t)!; gl.shaderSource(sh, s); gl.compileShader(sh); if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? "shader"); return sh; };
  const p = gl.createProgram()!; gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link");
  return p;
}

function drawOverlay(c: CanvasRenderingContext2D, v: View, items: Drawable[], labels: Label[], dpr: number) {
  c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, v.w, v.h);
  const sx = (x: number) => (x - v.x) * v.scale + v.w / 2, sy = (y: number) => (y - v.y) * v.scale + v.h / 2;
  for (const it of items) if (it.sprite) {
    const s = it.r * 2.3 * v.scale; c.save(); c.globalAlpha = it.alpha; c.translate(sx(it.x), sy(it.y)); c.rotate(it.angle);
    c.drawImage(it.sprite, -s / 2, -s / 2, s, s); c.restore();
  }
  c.textAlign = "center"; c.font = "600 13px system-ui, sans-serif"; c.lineJoin = "round";
  for (const l of labels) {
    const x = sx(l.x), y = sy(l.y), r = l.r * v.scale;
    if (x < -80 || y < -80 || x > v.w + 80 || y > v.h + 80) continue;
    if (l.hp < 0.995) {
      const bw = Math.max(26, r * 1.6); c.fillStyle = "rgba(0,0,0,.45)"; c.fillRect(x - bw / 2, y + r + 6, bw, 5);
      c.fillStyle = l.hp > 0.5 ? "#6fd36f" : l.hp > 0.25 ? "#e5c541" : "#e5594a"; c.fillRect(x - bw / 2, y + r + 6, bw * l.hp, 5);
    }
    if (l.text) { c.lineWidth = 3; c.strokeStyle = "rgba(0,0,0,.6)"; c.strokeText(l.text, x, y - r - 8); c.fillStyle = "#fff"; c.fillText(l.text, x, y - r - 8); }
  }
}

class GLRenderer implements Renderer {
  kind = "webgl2" as const;
  private overlay: CanvasRenderingContext2D;
  private tp: WebGLProgram; private sp: WebGLProgram; private tex!: WebGLTexture;
  private tvao: WebGLVertexArrayObject; private svao: WebGLVertexArrayObject; private ibuf: WebGLBuffer;
  private inst = new Float32Array(2048 * 12); private world = CFG.worldSize; private w = 1; private h = 1;
  private u: Record<string, WebGLUniformLocation | null> = {};
  constructor(private canvas: HTMLCanvasElement, overlay: HTMLCanvasElement, private gl: WebGL2RenderingContext) {
    this.overlay = overlay.getContext("2d")!;
    this.tp = compile(gl, TERRAIN_VS, TERRAIN_FS); this.sp = compile(gl, SPRITE_VS, SPRITE_FS);
    for (const [k, p] of [["t", this.tp], ["s", this.sp]] as const) for (const n of ["uCam", "uScale", "uRes", "uWorld"]) this.u[k + n] = gl.getUniformLocation(p, n);
    this.tvao = gl.createVertexArray()!; gl.bindVertexArray(this.tvao);
    const qb = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, qb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
    let l = gl.getAttribLocation(this.tp, "aPos"); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
    this.svao = gl.createVertexArray()!; gl.bindVertexArray(this.svao);
    const cq = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, cq);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);
    l = gl.getAttribLocation(this.sp, "aQuad"); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
    this.ibuf = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, this.ibuf); gl.bufferData(gl.ARRAY_BUFFER, this.inst.byteLength, gl.DYNAMIC_DRAW);
    for (const [name, off] of [["iPosR", 0], ["iColA", 4], ["iExtra", 8]] as const) {
      l = gl.getAttribLocation(this.sp, name); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 4, gl.FLOAT, false, 48, off * 4); gl.vertexAttribDivisor(l, 1);
    }
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }
  resize(w: number, h: number, dpr: number) {
    for (const c of [this.canvas, this.overlay.canvas]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); c.style.width = w + "px"; c.style.height = h + "px"; }
    this.w = w; this.h = h; this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }
  setWorld(world: WorldMap) {
    const gl = this.gl; this.world = world.size;
    this.tex = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, terrainImage(world));
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
  }
  frame(v: View, items: Drawable[], labels: Label[]) {
    const gl = this.gl, u = this.u;
    gl.clearColor(0.05, 0.12, 0.2, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.tp); gl.bindVertexArray(this.tvao); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform2f(u.tuCam, v.x, v.y); gl.uniform1f(u.tuScale, v.scale); gl.uniform2f(u.tuRes, v.w, v.h); gl.uniform1f(u.tuWorld, this.world);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    let n = 0; const d = this.inst;
    for (const it of items) {
      if (it.sprite || n >= 2048) continue;
      const o = n++ * 12;
      d[o] = it.x; d[o + 1] = it.y; d[o + 2] = it.r; d[o + 3] = it.angle; d[o + 4] = it.rgb[0]; d[o + 5] = it.rgb[1]; d[o + 6] = it.rgb[2]; d[o + 7] = it.alpha;
      d[o + 8] = it.flags; d[o + 9] = 0; d[o + 10] = it.kind; d[o + 11] = 0;
    }
    gl.useProgram(this.sp); gl.bindVertexArray(this.svao); gl.bindBuffer(gl.ARRAY_BUFFER, this.ibuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, d, 0, n * 12);
    gl.uniform2f(u.suCam, v.x, v.y); gl.uniform1f(u.suScale, v.scale); gl.uniform2f(u.suRes, v.w, v.h);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
    drawOverlay(this.overlay, v, items, labels, this.canvas.width / this.w);
  }
}

class Canvas2DRenderer implements Renderer {
  kind = "canvas2d" as const;
  private ctx: CanvasRenderingContext2D; private ov: CanvasRenderingContext2D; private terrain?: HTMLCanvasElement; private w = 1; private h = 1; private size = CFG.worldSize;
  constructor(private canvas: HTMLCanvasElement, overlay: HTMLCanvasElement) { this.ctx = canvas.getContext("2d")!; this.ov = overlay.getContext("2d")!; }
  resize(w: number, h: number, dpr: number) { for (const c of [this.canvas, this.ov.canvas]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); c.style.width = w + "px"; c.style.height = h + "px"; } this.w = w; this.h = h; }
  setWorld(world: WorldMap) { const t = document.createElement("canvas"); t.width = t.height = world.n; t.getContext("2d")!.putImageData(terrainImage(world), 0, 0); this.terrain = t; this.size = world.size; }
  frame(v: View, items: Drawable[], labels: Label[]) {
    const c = this.ctx, dpr = this.canvas.width / this.w; c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = "#0d1f33"; c.fillRect(0, 0, v.w, v.h); c.imageSmoothingEnabled = true;
    if (this.terrain) c.drawImage(this.terrain, (0 - v.x) * v.scale + v.w / 2, (0 - v.y) * v.scale + v.h / 2, this.size * v.scale, this.size * v.scale);
    for (const it of items) {
      if (it.sprite) continue;
      const x = (it.x - v.x) * v.scale + v.w / 2, y = (it.y - v.y) * v.scale + v.h / 2, r = it.r * v.scale;
      if (x < -r || y < -r || x > v.w + r || y > v.h + r) continue;
      c.globalAlpha = it.alpha; c.fillStyle = `rgb(${it.rgb.map(q => (q * 255) | 0)})`; c.strokeStyle = "rgba(0,0,0,.45)"; c.lineWidth = Math.max(1, r * 0.12);
      c.beginPath(); c.arc(x, y, r, 0, 6.2832); c.fill(); c.stroke();
      if (it.kind === 0) { c.fillStyle = "#fff"; for (const s of [1, -1]) { c.beginPath(); c.arc(x + Math.cos(it.angle) * r * .45 - Math.sin(it.angle) * r * .3 * s, y + Math.sin(it.angle) * r * .45 + Math.cos(it.angle) * r * .3 * s, r * .17, 0, 6.2832); c.fill(); } }
    }
    c.globalAlpha = 1;
    drawOverlay(this.ov, v, items, labels, dpr);
  }
}

export function createRenderer(canvas: HTMLCanvasElement, overlay: HTMLCanvasElement, forceFallback = false): Renderer {
  if (!forceFallback) {
    try { const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance" }); if (gl) return new GLRenderer(canvas, overlay, gl); } catch (e) { console.warn("WebGL2 unavailable:", e); }
  }
  return new Canvas2DRenderer(canvas, overlay);
}
