// Mouse (cursor-relative), touch joystick, keyboard. Produces {angle, mag, ability}.
export class Controls {
  angle = 0; mag = 0; private abilityQueued = false;
  private mouse = { x: 0, y: 0, down: false };
  private joy: { id: number; cx: number; cy: number; x: number; y: number } | null = null;
  readonly touch = matchMedia("(pointer: coarse)").matches;
  onZoom?: (f: number) => void; onKey?: (k: string) => void;
  constructor(private el: HTMLElement, private abilityBtn: HTMLElement) {
    window.addEventListener("mousemove", e => { this.mouse.x = e.clientX; this.mouse.y = e.clientY; });
    el.addEventListener("mousedown", () => (this.abilityQueued = true));
    window.addEventListener("keydown", e => { if (e.code === "Space") { this.abilityQueued = true; e.preventDefault(); } else this.onKey?.(e.key); });
    window.addEventListener("wheel", e => this.onZoom?.(e.deltaY > 0 ? 0.92 : 1.08), { passive: true });
    el.addEventListener("touchstart", e => { for (const t of Array.from(e.changedTouches)) if (!this.joy && t.clientX < innerWidth * 0.6) this.joy = { id: t.identifier, cx: t.clientX, cy: t.clientY, x: t.clientX, y: t.clientY }; }, { passive: true });
    el.addEventListener("touchmove", e => { for (const t of Array.from(e.changedTouches)) if (this.joy?.id === t.identifier) { this.joy.x = t.clientX; this.joy.y = t.clientY; } }, { passive: true });
    const end = (e: TouchEvent) => { for (const t of Array.from(e.changedTouches)) if (this.joy?.id === t.identifier) { this.joy = null; this.mag = 0; } };
    el.addEventListener("touchend", end); el.addEventListener("touchcancel", end);
    abilityBtn.addEventListener("touchstart", e => { this.abilityQueued = true; e.preventDefault(); }, { passive: false });
    abilityBtn.addEventListener("click", () => (this.abilityQueued = true));
  }
  sample(w: number, h: number) {
    if (this.joy) {
      const dx = this.joy.x - this.joy.cx, dy = this.joy.y - this.joy.cy, d = Math.hypot(dx, dy);
      this.angle = Math.atan2(dy, dx); this.mag = Math.min(1, d / 60);
    } else if (!this.touch) {
      const dx = this.mouse.x - w / 2, dy = this.mouse.y - h / 2, d = Math.hypot(dx, dy);
      this.angle = Math.atan2(dy, dx); this.mag = Math.min(1, d / 90);
    } else this.mag = 0;
    const ab = this.abilityQueued; this.abilityQueued = false;
    return { angle: this.angle, mag: this.mag, ability: ab };
  }
  get joystick() { return this.joy; }
}
