// Minimal data-oriented ECS: entity ids index typed-array component columns (struct-of-arrays).
export type FieldType = "f32" | "i32" | "u8" | "u16";
const CTOR = { f32: Float32Array, i32: Int32Array, u8: Uint8Array, u16: Uint16Array } as const;

export class ComponentStore<S extends Record<string, FieldType>> {
  readonly cols: { [K in keyof S]: InstanceType<(typeof CTOR)[S[K]]> };
  constructor(readonly bit: number, schema: S, cap: number) {
    const c: any = {};
    for (const k in schema) c[k] = new CTOR[schema[k]](cap);
    this.cols = c;
  }
}

export class ECS {
  readonly mask: Uint32Array;
  readonly alive: Uint8Array;
  private free: number[] = [];
  private top = 0;
  private nextBit = 0;
  count = 0;
  constructor(readonly cap: number) {
    this.mask = new Uint32Array(cap);
    this.alive = new Uint8Array(cap);
  }
  define<S extends Record<string, FieldType>>(schema: S) {
    if (this.nextBit >= 32) throw new Error("max 32 components");
    return new ComponentStore(1 << this.nextBit++, schema, this.cap);
  }
  create(): number {
    const id = this.free.length ? this.free.pop()! : this.top++;
    if (id >= this.cap) { this.top--; return -1; }
    this.alive[id] = 1; this.mask[id] = 0; this.count++;
    return id;
  }
  destroy(id: number) {
    if (!this.alive[id]) return;
    this.alive[id] = 0; this.mask[id] = 0; this.free.push(id); this.count--;
  }
  add(id: number, ...stores: ComponentStore<any>[]) { for (const s of stores) this.mask[id] |= s.bit; }
  has(id: number, store: ComponentStore<any>) { return (this.mask[id] & store.bit) !== 0; }
  /** iterate living entities holding all given components */
  each(stores: ComponentStore<any>[], fn: (id: number) => void) {
    let m = 0;
    for (const s of stores) m |= s.bit;
    for (let i = 0; i < this.top; i++) if (this.alive[i] && (this.mask[i] & m) === m) fn(i);
  }
}
