import type { AudioEvent } from "@evenrealities/even_hub_sdk";

// Where the lab host listens. Opt-in per session: opened only after the tap that starts the mic.
const host = typeof location === "undefined" ? "" : location.hostname;
const labHost =
  /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/u.test(host) &&
  /^(?:\d{1,3}\.){3}\d{1,3}$/u.test(host)
    ? host
    : "127.0.0.1";
export const RECORDER_URL = `ws://${labHost}:17833/rec/v1`;

export const LABELS = ["—", "я", "спереди", "слева", "справа", "сзади"] as const;

function base64(bytes: Uint8Array) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

export type Recorder = {
  send(frame: AudioEvent, label: string): void;
  close(): void;
  status(): string;
};

// Streams frames with their metadata to the lab host. Never retries silently into the background.
export function openRecorder(source: string, url = RECORDER_URL): Recorder {
  let ws: WebSocket | undefined;
  let state = "соединение";
  let sent = 0;
  const started = performance.now();
  try {
    ws = new WebSocket(url);
    ws.onopen = () => {
      state = "идёт";
      ws?.send(JSON.stringify({ type: "start", source, at: Date.now() }));
    };
    ws.onerror = () => (state = "ошибка");
    ws.onclose = () => {
      if (state !== "ошибка") state = "закрыта";
    };
  } catch {
    state = "заблокирована";
  }
  return {
    send(frame, label) {
      if (ws?.readyState !== WebSocket.OPEN) return;
      // Drop instead of buffering without bound on a slow link.
      if (ws.bufferedAmount > 512 * 1024) return;
      sent++;
      ws.send(
        JSON.stringify({
          type: "frame",
          t: Math.round(performance.now() - started),
          dir: frame.direction,
          role: frame.speakerRole,
          label,
          pcm: base64(frame.audioPcm),
        }),
      );
    },
    close() {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "stop" }));
      ws?.close();
      ws = undefined;
    },
    status: () => `Запись: ${state} · ${sent}`,
  };
}
