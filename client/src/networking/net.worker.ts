// Network worker: owns the WebSocket, decodes binary packets off the main thread, posts typed arrays back (zero-copy transfer).
import * as P from "../../../shared/protocols/protocol";

let ws: WebSocket | null = null;
const ctx = self as unknown as Worker;

ctx.onmessage = (e: MessageEvent) => {
  const m = e.data;
  if (m.cmd === "connect") {
    ws = new WebSocket(m.url); ws.binaryType = "arraybuffer";
    ws.onopen = () => { ctx.postMessage({ t: "open" }); ws!.send(P.encodeJoin(m.name, m.token ?? "")); };
    ws.onclose = ev => ctx.postMessage({ t: "close", reason: ev.reason || "disconnected" });
    ws.onerror = () => ctx.postMessage({ t: "error" });
    ws.onmessage = ev => {
      let msg: P.ServerMsg;
      try { msg = P.decodeServer(new Uint8Array(ev.data as ArrayBuffer)); } catch { return; }
      if (msg.t === P.S.Snapshot) {
        const n = msg.ents.length, buf = new Float32Array(n * 8);
        for (let i = 0; i < n; i++) {
          const e = msg.ents[i], o = i * 8;
          buf[o] = e.id; buf[o + 1] = e.kind; buf[o + 2] = e.type; buf[o + 3] = e.x; buf[o + 4] = e.y; buf[o + 5] = e.angle; buf[o + 6] = e.hp; buf[o + 7] = e.flags;
        }
        ctx.postMessage({ t: "snap", tick: msg.tick, ack: msg.ack, self: msg.self, buf }, [buf.buffer]);
      } else ctx.postMessage(msg);
    };
  } else if (m.cmd === "send" && ws?.readyState === 1) ws.send(m.data);
  else if (m.cmd === "close") ws?.close();
};
