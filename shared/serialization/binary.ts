// Compact binary writer/reader (little-endian) with bounds checking.
export class ProtocolError extends Error {}

export class BinaryWriter {
  buf: Uint8Array;
  dv: DataView;
  pos = 0;
  constructor(cap = 256) {
    this.buf = new Uint8Array(cap);
    this.dv = new DataView(this.buf.buffer);
  }
  private ensure(n: number) {
    if (this.pos + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.pos + n) cap *= 2;
    const nb = new Uint8Array(cap);
    nb.set(this.buf);
    this.buf = nb;
    this.dv = new DataView(nb.buffer);
  }
  reset() { this.pos = 0; return this; }
  u8(v: number) { this.ensure(1); this.dv.setUint8(this.pos, v); this.pos += 1; return this; }
  u16(v: number) { this.ensure(2); this.dv.setUint16(this.pos, v, true); this.pos += 2; return this; }
  u32(v: number) { this.ensure(4); this.dv.setUint32(this.pos, v >>> 0, true); this.pos += 4; return this; }
  i16(v: number) { this.ensure(2); this.dv.setInt16(this.pos, v, true); this.pos += 2; return this; }
  f32(v: number) { this.ensure(4); this.dv.setFloat32(this.pos, v, true); this.pos += 4; return this; }
  str(s: string, maxBytes = 255) {
    const b = new TextEncoder().encode(s).subarray(0, maxBytes);
    this.u8(b.length); this.ensure(b.length); this.buf.set(b, this.pos); this.pos += b.length; return this;
  }
  /** copy of the written bytes */
  finish(): Uint8Array { return this.buf.slice(0, this.pos); }
}

export class BinaryReader {
  dv: DataView;
  pos = 0;
  constructor(public buf: Uint8Array) {
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  private need(n: number) { if (this.pos + n > this.buf.length) throw new ProtocolError("truncated packet"); }
  get remaining() { return this.buf.length - this.pos; }
  u8() { this.need(1); const v = this.dv.getUint8(this.pos); this.pos += 1; return v; }
  u16() { this.need(2); const v = this.dv.getUint16(this.pos, true); this.pos += 2; return v; }
  u32() { this.need(4); const v = this.dv.getUint32(this.pos, true); this.pos += 4; return v; }
  i16() { this.need(2); const v = this.dv.getInt16(this.pos, true); this.pos += 2; return v; }
  f32() { this.need(4); const v = this.dv.getFloat32(this.pos, true); this.pos += 4; return v; }
  str(maxBytes = 255) {
    const n = this.u8();
    if (n > maxBytes) throw new ProtocolError("string too long");
    this.need(n);
    const s = new TextDecoder().decode(this.buf.subarray(this.pos, this.pos + n));
    this.pos += n; return s;
  }
}
