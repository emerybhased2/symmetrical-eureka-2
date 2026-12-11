export type NetHandler = (m: any) => void;
export class Net {
  private w = new Worker("/net.worker.js");
  constructor(handler: NetHandler) { this.w.onmessage = e => handler(e.data); }
  connect(url: string, name: string, token: string) { this.w.postMessage({ cmd: "connect", url, name, token }); }
  send(data: Uint8Array) { this.w.postMessage({ cmd: "send", data }, [data.buffer]); }
  close() { this.w.postMessage({ cmd: "close" }); setTimeout(() => this.w.terminate(), 50); }
}
