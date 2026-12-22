import { afterEach, expect, test, vi } from "vite-plus/test";
import { AudioEvent, AudioInputSource, AudioSpeakerRole } from "@evenrealities/even_hub_sdk";
import { audioFrame, openParasloy } from "./parasloy";
import { defaults } from "./preferences";
import { LiveConversation } from "./liveConversation";

class FakeSocket {
  static OPEN = 1;
  static sockets: FakeSocket[] = [];
  readyState = 0;
  bufferedAmount = 0;
  sent: (string | ArrayBuffer)[] = [];
  onopen?: () => void;
  onclose?: () => void;
  onerror?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor(public url: string) {
    FakeSocket.sockets.push(this);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  send(data: string | ArrayBuffer) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}
const frame = () =>
  new AudioEvent({
    source: AudioInputSource.Glasses,
    speakerRole: AudioSpeakerRole.Other,
    direction: -42,
    audioPcm: new Uint8Array(1600).fill(42),
  });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeSocket.sockets = [];
});

test("audio header is little endian and preserves PCM", () => {
  const data = audioFrame(frame(), 0x12345678, 9600)!;
  const v = new DataView(data);
  expect([v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)]).toEqual([1, 1, 2, 0]);
  expect(v.getUint32(4, true)).toBe(0x12345678);
  expect(v.getBigUint64(8, true)).toBe(9600n);
  expect(v.getInt16(16, true)).toBe(-42);
  expect(v.getUint16(18, true)).toBe(800);
  expect(new Uint8Array(data, 20)).toEqual(frame().audioPcm);
  expect(audioFrame(new AudioEvent({ audioPcm: new Uint8Array(4) }), 0, 0)).toBeNull();
});

test("reconnect, backpressure, head, snapshots and explicit stop", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const audioControl = vi.fn(async () => true);
  const show = vi.fn();
  const client = openParasloy({ audioControl }, show);
  let ws = FakeSocket.sockets[0];
  ws.open();
  expect(JSON.parse(ws.sent[0] as string)).toEqual({ type: "start", mode: "conversation" });
  client.handle({ audioEvent: frame() });
  expect(JSON.parse(ws.sent[1] as string)).toEqual({ type: "gap" });
  ws.bufferedAmount = 20000;
  client.handle({ audioEvent: frame() });
  ws.bufferedAmount = 0;
  client.handle({ audioEvent: frame() });
  expect(JSON.parse(ws.sent[3] as string)).toEqual({ type: "gap" });
  expect(new DataView(ws.sent[4] as ArrayBuffer).getBigUint64(8, true)).toBe(1600n);
  await vi.advanceTimersByTimeAsync(200);
  expect(JSON.parse(ws.sent[5] as string)).toMatchObject({
    type: "head",
    sample: 2400,
    motion: "still",
    roll: 0,
  });
  ws.onmessage?.({
    data: JSON.stringify({
      version: 1,
      captions: [
        {
          speakerName: "X",
          speaker: { kind: "self", id: "1" },
          text: "Привет",
          isFinal: true,
          overlap: false,
          uncertain: false,
          speakerChange: false,
          muted: false,
        },
      ],
    }),
  });
  await vi.advanceTimersByTimeAsync(250);
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining("Я:\tПривет"), 4);
  await vi.advanceTimersByTimeAsync(5200);
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining("нет звука с очков"), 4);
  ws.close();
  await vi.advanceTimersByTimeAsync(500);
  ws = FakeSocket.sockets[1];
  ws.open();
  client.handle({ audioEvent: frame() });
  expect(new DataView(ws.sent[2] as ArrayBuffer).getBigUint64(8, true)).toBe(0n);
  expect(JSON.parse(ws.sent[0] as string)).toEqual({ type: "start", mode: "conversation" });
  await client.stop();
  expect(JSON.parse(ws.sent[3] as string)).toEqual({ type: "stop" });
  expect(audioControl).toHaveBeenCalledWith(false);
  await vi.advanceTimersByTimeAsync(20000);
  expect(FakeSocket.sockets).toHaveLength(2);
});

test.each([60, 300])(
  "invisible partials do not reserve slots between paints (%i ms)",
  async (interval) => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const frames: string[][] = [];
    let release: (() => void) | undefined;
    const client = openParasloy({ audioControl: async () => true }, (value) => {
      if (!value.includes("\t")) return;
      frames.push(value.split("\n"));
      if (interval === 300 && frames.length === 1)
        return new Promise<void>((resolve) => {
          release = resolve;
        });
    });
    const ws = FakeSocket.sockets[0];
    ws.open();
    const send = (words: number, final = false) => {
      const captions = Array.from({ length: 9 }, (_, i) => ({
        turnId: "t" + (i + 1),
        speakerName: "Я",
        text: i === 8 ? "да ".repeat(words).trim() : "Слово " + i,
        isFinal: i !== 8 || final,
        overlap: false,
        uncertain: false,
        speakerChange: false,
      }));
      ws.onmessage?.({ data: JSON.stringify({ version: 1, captions }) });
    };
    send(15);
    await vi.advanceTimersByTimeAsync(250);
    await vi.advanceTimersByTimeAsync(interval);
    send(50);
    await vi.advanceTimersByTimeAsync(interval);
    send(15, true);
    release?.();
    await vi.advanceTimersByTimeAsync(300);
    await client.stop();
    expect(frames.map((lines) => lines.findIndex((line) => line.startsWith("› ")) + 1)).toEqual([
      1, 1,
    ]);
    expect(frames[1].slice(1)).toEqual(frames[0].slice(1));
  },
);

test("repeated snapshots do not wake text, new words do, and a retraction clears it", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const show = vi.fn();
  const client = openParasloy({ audioControl: async () => true }, show);
  const ws = FakeSocket.sockets[0];
  ws.open();
  function snapshot(text: string) {
    const captions = text
      ? [
          {
            speakerName: "Я",
            text,
            isFinal: true,
            overlap: false,
            uncertain: false,
            speakerChange: false,
          },
        ]
      : [];
    ws.onmessage?.({ data: JSON.stringify({ version: 1, captions }) });
  }
  snapshot("Текст");
  await vi.advanceTimersByTimeAsync(250);
  const bright = show.mock.lastCall![0];
  expect(show).toHaveBeenLastCalledWith(bright, 4);
  show.mockClear();
  for (let i = 0; i < 4; i++) {
    await vi.advanceTimersByTimeAsync(2900);
    snapshot("Текст");
  }
  expect(show).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(300);
  expect(show).toHaveBeenCalledExactlyOnceWith(bright, 2);
  snapshot("Текст продолжается");
  await vi.advanceTimersByTimeAsync(250);
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining("продолжается"), 4);
  snapshot("");
  await vi.advanceTimersByTimeAsync(250);
  expect(show).toHaveBeenLastCalledWith(expect.not.stringContaining("Текст"), 4);
  await client.stop();
});

test("settings apply without reconnect; timed and manual clears resist snapshot replay", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const show = vi.fn();
  const client = openParasloy({ audioControl: async () => true }, show);
  const ws = FakeSocket.sockets[0];
  ws.open();
  const options = {
    ...defaults,
    brightness: 3 as const,
    dim: 5 as const,
    clear: 30 as const,
    direction: false,
    speakers: "numbers" as const,
  };
  const row = {
    text: "Добрый день",
    turnId: "t1",
    speakerName: "Анна",
    direction: 40,
    isFinal: true,
    uncertain: false,
    overlap: false,
    speakerChange: false,
  };
  function send(extra = false) {
    client.handle({ audioEvent: frame() });
    ws.onmessage?.({
      data: JSON.stringify({
        version: 1,
        captions: extra ? [row, { ...row, turnId: "t2", text: "Новая фраза" }] : [row],
      }),
    });
  }
  send();
  await vi.advanceTimersByTimeAsync(260);
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining("<<"), 4);
  client.configure(options);
  await vi.advanceTimersByTimeAsync(260);
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining("№1:\tДобрый день"), 3);
  for (let n = 0; n < 10; n++) {
    send();
    await vi.advanceTimersByTimeAsync(3000);
    if (n === 1) expect(show).toHaveBeenLastCalledWith(expect.stringContaining("Добрый день"), 2);
  }
  send();
  await vi.advanceTimersByTimeAsync(300);
  expect(show).toHaveBeenLastCalledWith(" ", 3);
  send(true);
  await vi.advanceTimersByTimeAsync(300);
  expect(show).toHaveBeenLastCalledWith(expect.stringMatching(/^› №1:\tНовая фраза\n{7}$/u), 3);
  client.clear();
  send(true);
  await vi.advanceTimersByTimeAsync(300);
  expect(show).toHaveBeenLastCalledWith(" ", 3);
  expect(FakeSocket.sockets).toHaveLength(1);
  await client.stop();
});

test("diagnostics are opt-in, rate limited and scoped to the current socket", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const page = { visibilityState: "visible" };
  vi.stubGlobal("document", page);
  const counters = { retries: 0, displayErrors: 0 };
  const start = () =>
    openParasloy({ audioControl: async () => true }, vi.fn(), vi.fn(), defaults, counters);
  const client = start();
  const snapshot = (ws: FakeSocket, diagId?: unknown) =>
    ws.onmessage?.({ data: JSON.stringify({ version: 1, captions: [], diagId }) });
  const reports = (ws: FakeSocket) =>
    ws.sent.flatMap((data) => {
      if (typeof data !== "string") return [];
      const message = JSON.parse(data);
      return message.type === "diag" ? [message] : [];
    });
  const ws = FakeSocket.sockets[0];
  ws.open();
  for (const id of [undefined, null, "1", true, 0, -1, 1.5, 2147483648]) snapshot(ws, id);
  ws.onmessage?.({ data: JSON.stringify({ version: 2, captions: [], diagId: 1 }) });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(reports(ws)).toEqual([]);
  client.handle({ audioEvent: frame() });
  ws.bufferedAmount = 20000;
  client.handle({ audioEvent: frame() });
  ws.bufferedAmount = 0;
  snapshot(ws, 1);
  const first = { type: "diag", ack: 1, frames: 1, retries: 0, displayErrors: 0, visible: true };
  expect(reports(ws)).toEqual([first]);
  snapshot(ws, 2147483647);
  snapshot(ws, -1);
  page.visibilityState = "hidden";
  counters.displayErrors++;
  await vi.advanceTimersByTimeAsync(9999);
  expect(reports(ws)).toEqual([first]);
  await vi.advanceTimersByTimeAsync(1);
  expect(reports(ws)).toEqual([
    first,
    { ...first, ack: 2147483647, visible: false, displayErrors: 1 },
  ]);
  ws.close();
  await vi.advanceTimersByTimeAsync(500);
  const next = FakeSocket.sockets[1];
  next.open();
  snapshot(ws, 99);
  snapshot(next);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(reports(next)).toEqual([]);
  snapshot(next, 1);
  const reset = { ...first, frames: 0, retries: 1, displayErrors: 1, visible: false };
  expect(reports(next)).toEqual([reset]);
  await client.stop();
  const resumed = start();
  const third = FakeSocket.sockets[2];
  third.open();
  snapshot(third, 1);
  expect(reports(third)).toEqual([reset]);
  await resumed.stop();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(reports(third)).toEqual([reset]);
});

test("watchdog reconnects with capped exponential backoff and cancels on stop", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const client = openParasloy({ audioControl: vi.fn(async () => true) }, vi.fn());
  FakeSocket.sockets[0].open();
  await vi.advanceTimersByTimeAsync(12_200);
  expect(FakeSocket.sockets[0].readyState).toBe(3);
  await vi.advanceTimersByTimeAsync(500);
  expect(FakeSocket.sockets).toHaveLength(2);
  FakeSocket.sockets[1].close();
  await vi.advanceTimersByTimeAsync(999);
  expect(FakeSocket.sockets).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(FakeSocket.sockets).toHaveLength(3);
  await client.stop();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(FakeSocket.sockets).toHaveLength(3);
});

test("status reports audio, silence, reconnect countdown and stop", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const show = vi.fn();
  const status = vi.fn();
  const client = openParasloy({ audioControl: vi.fn(async () => true) }, show, status);
  expect(status).toHaveBeenLastCalledWith({
    connection: "connecting",
    retrySeconds: 0,
    framesPerSecond: 0,
  });
  const ws = FakeSocket.sockets[0];
  ws.open();
  client.handle({ audioEvent: frame() });
  expect(status).toHaveBeenLastCalledWith({
    connection: "connected",
    retrySeconds: 0,
    framesPerSecond: 1,
  });
  await vi.advanceTimersByTimeAsync(3400);
  expect(status).toHaveBeenLastCalledWith({
    connection: "connected",
    retrySeconds: 0,
    framesPerSecond: 0,
  });
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining("нет звука с очков"), 4);
  client.handle({ audioEvent: frame() });
  await vi.advanceTimersByTimeAsync(400);
  expect(show).toHaveBeenLastCalledWith(expect.not.stringContaining("нет звука с очков"), 4);
  ws.close();
  expect(status).toHaveBeenLastCalledWith({
    connection: "retry",
    retrySeconds: 1,
    framesPerSecond: 1,
  });
  await client.stop();
  expect(status).toHaveBeenLastCalledWith({
    connection: "inactive",
    retrySeconds: 0,
    framesPerSecond: 0,
  });
});

test("muted captions are skipped and output has eight native slots", () => {
  const rows = [
    {
      speakerName: "A",
      speaker: { kind: "voice" as const, icon: 4 },
      text: "слово ".repeat(100),
      isFinal: true,
      overlap: false,
      uncertain: false,
      speakerChange: false,
      muted: false,
    },
  ];
  const live = new LiveConversation();
  expect(live.update(rows).split("\n")).toHaveLength(8);
  expect(live.update([{ ...rows[0], muted: true }])).toBe("");
});

test("conversation reserves a separate speaker column and shows sides from 17 degrees", () => {
  const row = {
    speakerName: "",
    speaker: { kind: "voice" as const, icon: 0 },
    text: "г".repeat(45),
    isFinal: true,
    uncertain: false,
    overlap: false,
    speakerChange: false,
  };
  const lines = new LiveConversation().update([row]).split("\n");
  expect(lines).toHaveLength(8);
  expect(lines[0]).toBe("› (^_^):\t" + row.text);
  expect(lines[0].split("\t")[1]).toHaveLength(45);
  const side = (direction?: number, speakerName = "") =>
    new LiveConversation().update([{ ...row, direction, speakerName, text: "Да" }]).trim();
  expect(side(17)).toBe("› << (^_^):\tДа");
  expect(side(-17)).toBe("› (^_^) >>:\tДа");
  for (const center of [16, -16, undefined]) expect(side(center)).toBe("› (^_^):\tДа");
  expect(side(17, "Я")).toBe("› Я:\tДа");
});

test("ignores non-snapshot control messages", async () => {
  const { isControlMessage } = await import("./parasloy");
  expect(isControlMessage('{"type":"gap"}')).toBe(true);
  expect(isControlMessage('{"version":1}')).toBe(false);
  expect(isControlMessage("nope")).toBe(false);
});

test("accepts 20-caption snapshots and keeps the newest on screen", async () => {
  const { decodeSnapshot } = await import("./captions");
  const captions = Array.from({ length: 20 }, (_, i) => ({
    speakerName: "",
    speaker: { id: "me", kind: "self", icon: 0 },
    text: `реплика ${i}`,
    isFinal: true,
    overlap: false,
    uncertain: false,
    speakerChange: false,
  }));
  const rows = decodeSnapshot(JSON.stringify({ version: 1, captions }));
  expect(rows).toHaveLength(20);
  const screen = new LiveConversation().update(rows!).split("\n");
  expect(screen).toHaveLength(8);
  expect(screen.join("\n")).toContain("реплика 19");
  expect(screen.join("\n")).not.toContain("реплика 0\n");
});
