// Uniform spatial hash grid, rebuilt each tick without per-tick allocation (linked lists in typed arrays).
export class SpatialGrid {
  private head: Int32Array;
  private next: Int32Array;
  readonly cols: number;
  constructor(readonly size: number, readonly cell: number, maxEntities: number) {
    this.cols = Math.ceil(size / cell);
    this.head = new Int32Array(this.cols * this.cols).fill(-1);
    this.next = new Int32Array(maxEntities).fill(-1);
  }
  clear() { this.head.fill(-1); }
  insert(id: number, x: number, y: number) {
    const cx = Math.min(this.cols - 1, Math.max(0, (x / this.cell) | 0));
    const cy = Math.min(this.cols - 1, Math.max(0, (y / this.cell) | 0));
    const c = cy * this.cols + cx;
    this.next[id] = this.head[c]; this.head[c] = id;
  }
  /** calls fn(id) for every entity in cells overlapping the circle (broad phase: caller does exact test) */
  query(x: number, y: number, r: number, fn: (id: number) => void) {
    const c0 = Math.max(0, ((x - r) / this.cell) | 0), c1 = Math.min(this.cols - 1, ((x + r) / this.cell) | 0);
    const r0 = Math.max(0, ((y - r) / this.cell) | 0), r1 = Math.min(this.cols - 1, ((y + r) / this.cell) | 0);
    for (let cy = r0; cy <= r1; cy++) for (let cx = c0; cx <= c1; cx++)
      for (let e = this.head[cy * this.cols + cx]; e !== -1; e = this.next[e]) fn(e);
  }
}
