export class Camera {
  x = 3000; y = 3000; scale = 1; userZoom = 1;
  update(tx: number, ty: number, radius: number, w: number, h: number, dt: number) {
    const k = 1 - Math.exp(-dt * 10);
    this.x += (tx - this.x) * k; this.y += (ty - this.y) * k;
    const target = (Math.min(w, h) / (700 + radius * 11)) * this.userZoom;
    this.scale += (target - this.scale) * (1 - Math.exp(-dt * 3));
  }
  snap(x: number, y: number) { this.x = x; this.y = y; }
  zoomBy(f: number) { this.userZoom = Math.max(0.55, Math.min(1.7, this.userZoom * f)); }
  toWorld(sx: number, sy: number, w: number, h: number) { return { x: (sx - w / 2) / this.scale + this.x, y: (sy - h / 2) / this.scale + this.y }; }
}
