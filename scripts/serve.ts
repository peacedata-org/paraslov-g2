/// <reference types="bun" />
import { readdirSync, readFileSync } from "node:fs";
import { dialogue } from "../src/lab/dialogue";

// Serve only packaged files, not sources, the checkout or device diagnostics.
const { LAB_HOST, LAB_PHONE } = process.env;
function site(hostname: string, port: number, root: string) {
  const files = new Map<string, Blob>();
  for (const path of [
    "index.html",
    ...readdirSync(`${root}/dist/assets`).map((name) => `assets/${name}`),
  ]) {
    files.set(`/${path}`, Bun.file(`${root}/dist/${path}`));
  }
  const manifest = readFileSync(`${root}/app.json`, "utf8").replace(
    "ws://127.0.0.1:17833",
    `ws://${hostname}:17833`,
  );
  files.set("/app.json", new Blob([manifest], { type: "application/json" }));
  Bun.serve({
    hostname,
    port,
    fetch(req, server) {
      const ip = server.requestIP(req)?.address;
      if (!ip || (ip !== hostname && ip !== LAB_PHONE)) {
        console.warn(`403 from ${ip ?? "unknown"} on :${port}`);
        return new Response(null, { status: 403 });
      }
      if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405 });
      const path = new URL(req.url).pathname;
      const file = files.get(path === "/" ? "/index.html" : path);
      if (!file) return new Response(null, { status: 404 });
      return new Response(file, {
        headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
      });
    },
  });
}
for (const host of new Set(["127.0.0.1", ...(LAB_HOST && LAB_PHONE ? [LAB_HOST] : [])])) {
  site(host, 5173, "lab/probes");
  site(host, 5174, "lab/raycaster");
}

// A read-only fixture source, never a transport for conversations. No device input is used.
const fixture = Bun.serve({
  hostname: "127.0.0.1",
  port: 17832,
  fetch(req, server) {
    if (new URL(req.url).pathname === "/demo/v1" && server.upgrade(req)) return;
    return new Response(null, { status: 404 });
  },
  websocket: {
    maxPayloadLength: 1024,
    open(ws) {
      ws.subscribe("demo");
    },
    message(ws) {
      ws.close(1008, "read-only");
    },
  },
});
let frame = 0;
setInterval(() => {
  fixture.publish("demo", JSON.stringify({ version: 1, captions: dialogue[frame] }));
  frame = (frame + 1) % dialogue.length;
}, 450);
console.log("Lab :5173 · Foldwake :5174 · synthetic WS 127.0.0.1:17832/demo/v1");

// Opt-in lab recorder: only the allowed phone, only on the home LAN, files stay in lab/recordings.
if (LAB_HOST && LAB_PHONE) {
  const { mkdirSync, appendFileSync, openSync, writeSync, closeSync } = await import("node:fs");
  mkdirSync("lab/recordings", { recursive: true });
  type Session = { base: string; fd: number; bytes: number; meta: string };
  const sessions = new WeakMap<object, Session>();
  function wavHeader(bytes: number, rate = 16000) {
    const h = Buffer.alloc(44);
    h.write("RIFF", 0);
    h.writeUInt32LE(36 + bytes, 4);
    h.write("WAVE", 8);
    h.write("fmt ", 12);
    h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20);
    h.writeUInt16LE(1, 22);
    h.writeUInt32LE(rate, 24);
    h.writeUInt32LE(rate * 2, 28);
    h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34);
    h.write("data", 36);
    h.writeUInt32LE(bytes, 40);
    return h;
  }
  function finish(s: Session) {
    writeSync(s.fd, wavHeader(s.bytes), 0, 44, 0);
    closeSync(s.fd);
    console.log(`rec saved ${s.base}.wav (${(s.bytes / 32000).toFixed(1)} s)`);
  }
  Bun.serve<string>({
    hostname: LAB_HOST,
    port: 17833,
    fetch(req, server) {
      if (server.requestIP(req)?.address !== LAB_PHONE) return new Response(null, { status: 403 });
      const path = new URL(req.url).pathname;
      if ((path === "/rec/v1" || path === "/ping/v1") && server.upgrade(req, { data: path }))
        return;
      return new Response(null, { status: 404 });
    },
    websocket: {
      maxPayloadLength: 256 * 1024,
      message(ws, raw) {
        let msg: any;
        try {
          msg = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (!msg || typeof msg !== "object" || Array.isArray(msg)) return;
        if (ws.data === "/ping/v1") {
          if (
            typeof msg.uptime !== "number" ||
            !Number.isFinite(msg.uptime) ||
            msg.uptime < 0 ||
            !["visible", "hidden", "unknown"].includes(msg.visibilityState) ||
            typeof msg.menuState !== "string" ||
            !/^(menu(?::(?:main|legacy))?|test|busy|closed)$/.test(msg.menuState)
          )
            return;
          const line = `${new Date().toISOString()} ping ${Math.floor(msg.uptime)} visible=${msg.visibilityState === "visible"} state=${msg.menuState}`;
          console.log(line);
          appendFileSync("lab/recordings/heartbeat.log", line + "\n");
          return;
        }
        let s = sessions.get(ws);
        if (msg.type === "start" && !s) {
          const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
          const src = String(msg.source).replace(/[^\p{L}\w-]/gu, "") || "mic";
          const base = `lab/recordings/${stamp}-${src}`;
          const fd = openSync(`${base}.wav`, "w");
          writeSync(fd, wavHeader(0));
          s = { base, fd, bytes: 0, meta: `${base}.jsonl` };
          sessions.set(ws, s);
          console.log(`rec start ${base}`);
        } else if (msg.type === "frame" && s && typeof msg.pcm === "string") {
          const pcm = Buffer.from(msg.pcm, "base64");
          writeSync(s.fd, pcm, 0, pcm.length, 44 + s.bytes);
          appendFileSync(
            s.meta,
            JSON.stringify({
              t: msg.t,
              at: s.bytes / 2,
              n: pcm.length / 2,
              dir: msg.dir,
              role: msg.role,
              label: msg.label,
            }) + "\n",
          );
          s.bytes += pcm.length;
        } else if (msg.type === "stop" && s) {
          finish(s);
          sessions.delete(ws);
        }
      },
      close(ws) {
        const s = sessions.get(ws);
        if (s) {
          finish(s);
          sessions.delete(ws);
        }
      },
    },
  });
  console.log(`Recorder ws://${LAB_HOST}:17833/rec/v1 (phone ${LAB_PHONE} only)`);
}
