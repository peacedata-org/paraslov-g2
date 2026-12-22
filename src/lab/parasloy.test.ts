import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  AudioEvent,
  AudioInputSource,
  AudioSpeakerRole,
  DeviceConnectType,
} from "@evenrealities/even_hub_sdk";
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

test("switching rows while a paint is pending keeps the real placement", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  let release: (() => void) | undefined;
  let hold = false;
  const show = vi.fn<(text: string) => Promise<void> | undefined>(() =>
    hold ? new Promise<void>((resolve) => (release = resolve)) : undefined,
  );
  const client = openParasloy({ audioControl: async () => true }, show);
  const ws = FakeSocket.sockets[0];
  ws.open();
  const base = Array.from({ length: 8 }, (_, i) => said("t" + (i + 1), "Слово " + i));
  const send = async (...rows: object[]) => {
    publish(ws, ...base, ...rows);
    await vi.advanceTimersByTimeAsync(300);
  };
  await send();
  await send(said("t9", "да ".repeat(16).trim(), false));
  hold = true;
  await send(said("t9", "Да"));
  client.configure({ ...defaults, layout: "compact" });
  client.configure(defaults);
  hold = false;
  release!();
  await send(said("t9", "Да"), said("t10", "Дальше"));
  const rows = show.mock.lastCall![0].split("\n").map((line) => line.split("\t")[1] ?? "");
  expect(rows.slice(0, 3)).toEqual(["", "Да", "Дальше"]);
  await client.stop();
});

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

test.each([16180, 16200])(
  "a diagnostic report that does not fit waits and keeps audio (buffered %i bytes)",
  async (buffered) => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("document", { visibilityState: "visible" });
    const client = openParasloy({ audioControl: async () => true }, vi.fn(), vi.fn(), defaults, {
      retries: 0,
      displayErrors: 0,
    });
    const ws = FakeSocket.sockets[0];
    const record = ws.send.bind(ws);
    ws.send = (data) => {
      record(data);
      ws.bufferedAmount +=
        typeof data === "string" ? new TextEncoder().encode(data).byteLength : data.byteLength;
    };
    const snapshot = (diagId: number) =>
      ws.onmessage?.({ data: JSON.stringify({ version: 1, captions: [], diagId }) });
    const reports = () =>
      ws.sent.flatMap((data) => {
        if (typeof data !== "string") return [];
        const message = JSON.parse(data);
        return message.type === "diag" ? [message] : [];
      });
    ws.open();
    client.handle({ audioEvent: frame() });
    ws.bufferedAmount = buffered;
    snapshot(1);
    client.handle({ audioEvent: frame() });
    expect(ws.sent.at(-1)).toBeInstanceOf(ArrayBuffer);
    expect(ws.bufferedAmount).toBe(buffered + 1620);
    snapshot(2);
    expect(reports()).toEqual([]);
    ws.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(200);
    expect(reports()).toEqual([
      { type: "diag", ack: 2, frames: 2, retries: 0, displayErrors: 0, visible: true },
    ]);
    await client.stop();
  },
);

test("a diagnostic report may fill the buffer up to the limit, counted only once sent", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("document", { visibilityState: "visible" });
  const client = openParasloy({ audioControl: async () => true }, vi.fn(), vi.fn(), defaults, {
    retries: 0,
    displayErrors: 0,
  });
  const ws = FakeSocket.sockets[0];
  ws.open();
  const report = { type: "diag", ack: 1, frames: 0, retries: 0, displayErrors: 0, visible: true };
  const bytes = new TextEncoder().encode(JSON.stringify(report)).byteLength;
  const snapshot = () =>
    ws.onmessage?.({ data: JSON.stringify({ version: 1, captions: [], diagId: 1 }) });
  ws.sent = [];
  ws.bufferedAmount = 16200 - bytes + 1;
  snapshot();
  expect(ws.sent).toEqual([]);
  ws.bufferedAmount = 16200 - bytes;
  const send = vi.spyOn(ws, "send").mockImplementationOnce(() => {
    throw new Error("send failed");
  });
  snapshot();
  snapshot();
  expect(send).toHaveBeenCalledTimes(2);
  expect(ws.sent.map((data) => JSON.parse(data as string))).toEqual([report]);
  await client.stop();
});

test.each([16180, 16200])(
  "a head report that does not fit waits and keeps audio (buffered %i bytes)",
  async (buffered) => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const client = openParasloy({ audioControl: async () => true }, vi.fn());
    const ws = FakeSocket.sockets[0];
    const record = ws.send.bind(ws);
    ws.send = (data) => {
      record(data);
      ws.bufferedAmount +=
        typeof data === "string" ? new TextEncoder().encode(data).byteLength : data.byteLength;
    };
    ws.open();
    client.handle({ audioEvent: frame() });
    ws.sent = [];
    ws.bufferedAmount = buffered;
    await vi.advanceTimersByTimeAsync(200);
    expect(ws.sent).toEqual([]);
    client.handle({ audioEvent: frame() });
    expect(ws.sent).toHaveLength(1);
    expect(ws.sent[0]).toBeInstanceOf(ArrayBuffer);
    expect(ws.bufferedAmount).toBe(buffered + 1620);
    ws.sent = [];
    ws.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(200);
    expect(ws.sent.map((data) => JSON.parse(data as string))).toEqual([
      { type: "head", sample: 1600, motion: "still", roll: 0 },
    ]);
    await client.stop();
  },
);

test("a head report may fill the buffer up to the limit", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const client = openParasloy({ audioControl: async () => true }, vi.fn());
  const ws = FakeSocket.sockets[0];
  ws.open();
  const report = { type: "head", sample: 0, motion: "still", roll: 0 };
  const bytes = new TextEncoder().encode(JSON.stringify(report)).byteLength;
  ws.sent = [];
  ws.bufferedAmount = 16200 - bytes + 1;
  await vi.advanceTimersByTimeAsync(200);
  expect(ws.sent).toEqual([]);
  ws.bufferedAmount = 16200 - bytes;
  await vi.advanceTimersByTimeAsync(200);
  expect(ws.sent.map((data) => JSON.parse(data as string))).toEqual([report]);
  await client.stop();
});

test("a failed head send does not hold back a delayed diagnostic report", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("document", { visibilityState: "visible" });
  const client = openParasloy({ audioControl: async () => true }, vi.fn(), undefined, defaults, {
    retries: 0,
    displayErrors: 0,
  });
  const ws = FakeSocket.sockets[0];
  ws.open();
  ws.sent = [];
  ws.bufferedAmount = 16200;
  ws.onmessage?.({ data: JSON.stringify({ version: 1, captions: [], diagId: 1 }) });
  expect(ws.sent).toEqual([]);
  ws.bufferedAmount = 0;
  const record = ws.send.bind(ws);
  let failures = 0;
  ws.send = (data) => {
    if (!failures && JSON.parse(data as string).type === "head") {
      failures++;
      throw new Error("send failed");
    }
    record(data);
  };
  const sent = () => ws.sent.map((data) => JSON.parse(data as string));
  const report = { type: "diag", ack: 1, frames: 0, retries: 0, displayErrors: 0, visible: true };
  await vi.advanceTimersByTimeAsync(200);
  expect(failures).toBe(1);
  expect(sent()).toEqual([report]);
  ws.sent = [];
  await vi.advanceTimersByTimeAsync(200);
  expect(sent()).toEqual([{ type: "head", sample: 0, motion: "still", roll: 0 }]);
  await client.stop();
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

const said = (turnId: string, text: string, isFinal = true) => ({
  turnId,
  text,
  isFinal,
  speakerName: "Я",
  uncertain: false,
  overlap: false,
  speakerChange: false,
});
const publish = (ws: FakeSocket, ...captions: object[]) =>
  ws.onmessage?.({ data: JSON.stringify({ version: 1, captions }) });

test("cleared speech stays cleared across reconnect replay; new speech still arrives", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const show = vi.fn();
  const client = openParasloy({ audioControl: async () => true }, show);
  const screen = () => show.mock.lastCall![0] as string;
  let ws = FakeSocket.sockets[0];
  ws.open();
  publish(ws, said("t1", "Старая фраза"), said("t2", "Встретимся в пять", false));
  await vi.advanceTimersByTimeAsync(250);
  client.clear();
  expect(screen()).not.toContain("фраза");
  ws.close();
  await vi.advanceTimersByTimeAsync(500);
  ws = FakeSocket.sockets[1];
  ws.open();
  // Android sends an empty snapshot on start, then replays its history.
  publish(ws);
  publish(ws, said("t1", "Старая фраза"), said("t2", "Встретимся в 5."));
  await vi.advanceTimersByTimeAsync(300);
  expect(screen()).not.toContain("фраза");
  expect(screen()).not.toContain("Встретимся");
  publish(ws, said("t1", "Старая фраза"), said("t2", "Встретимся в 5."), said("t3", "Новая"));
  await vi.advanceTimersByTimeAsync(300);
  expect(screen()).toContain("Новая");
  expect(screen()).not.toContain("Встретимся");
  expect(screen()).not.toContain("фраза");
  await client.stop();
});

test("a final with new words revives the cleared tail; a restarted session is not hidden", () => {
  const live = new LiveConversation();
  live.update([said("t1", "Я буду", false)]);
  live.clear();
  expect(live.update([said("t1", "Я буду.")])).toBe("");
  expect(live.update([said("t1", "Я буду дома.")])).toContain("Я буду дома.");
  live.clear();
  live.update([]);
  expect(live.update([said("t1", "Привет")])).toContain("Привет");
});

test("clear overtakes a repaint that is still in flight", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const releases: (() => void)[] = [];
  const show = vi.fn<(text: string) => Promise<void>>(
    () => new Promise<void>((resolve) => releases.push(resolve)),
  );
  const client = openParasloy({ audioControl: async () => true }, show);
  releases.shift()!();
  const ws = FakeSocket.sockets[0];
  ws.open();
  await vi.advanceTimersByTimeAsync(400);
  releases.shift()?.();
  publish(ws, said("t1", "Секрет"));
  await vi.advanceTimersByTimeAsync(400);
  expect(show.mock.lastCall![0]).toContain("Секрет");
  client.clear();
  expect(show.mock.lastCall![0]).not.toContain("Секрет");
  const calls = show.mock.calls.length;
  for (const release of releases.splice(0)) release();
  await vi.advanceTimersByTimeAsync(1000);
  expect(show.mock.calls.slice(calls).join()).not.toContain("Секрет");
  await client.stop();
});

const microphoneCalls = (audioControl: { mock: { calls: unknown[][] } }) =>
  audioControl.mock.calls.filter(([on]) => on).length;

test("only a lost glasses link reopens the microphone", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const audioControl = vi.fn<(on: boolean) => Promise<boolean>>(async () => true);
  const imuControl = vi.fn(async () => true);
  const client = openParasloy({ audioControl, imuControl }, vi.fn());
  const ws = FakeSocket.sockets[0];
  ws.open();
  client.handle({ audioEvent: frame() });
  // Silence, a repeated status and an Android reconnect are not a glasses break.
  await vi.advanceTimersByTimeAsync(10_000);
  client.device(DeviceConnectType.Connected);
  client.device(DeviceConnectType.Connecting);
  ws.close();
  await vi.advanceTimersByTimeAsync(500);
  const next = FakeSocket.sockets[1];
  next.open();
  expect(microphoneCalls(audioControl)).toBe(1);
  client.handle({ audioEvent: frame() });
  next.sent.length = 0;
  client.device(DeviceConnectType.Disconnected);
  await vi.advanceTimersByTimeAsync(5000);
  expect(microphoneCalls(audioControl)).toBe(1);
  client.device(DeviceConnectType.Connecting);
  client.device(DeviceConnectType.Connected);
  client.device(DeviceConnectType.Connected);
  await vi.advanceTimersByTimeAsync(500);
  client.handle({ audioEvent: frame() });
  await vi.advanceTimersByTimeAsync(5000);
  expect(microphoneCalls(audioControl)).toBe(2);
  expect(imuControl).toHaveBeenCalledTimes(2);
  expect(next.sent).toContain(JSON.stringify({ type: "gap" }));
  await client.stop();
  client.device(DeviceConnectType.ConnectionFailed);
  client.device(DeviceConnectType.Connected);
  await vi.advanceTimersByTimeAsync(5000);
  expect(microphoneCalls(audioControl)).toBe(2);
});

test("a refused reopen is retried a bounded number of times and stops for audio or stop", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const audioControl = vi
    .fn<(on: boolean) => Promise<boolean>>(async () => false)
    .mockResolvedValueOnce(true);
  const client = openParasloy({ audioControl }, vi.fn());
  const relink = () => {
    client.device(DeviceConnectType.Disconnected);
    client.device(DeviceConnectType.Connected);
  };
  relink();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(microphoneCalls(audioControl)).toBe(4);
  // The host resumed audio by itself.
  relink();
  await vi.advanceTimersByTimeAsync(500);
  client.handle({ audioEvent: frame() });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(microphoneCalls(audioControl)).toBe(5);
  relink();
  await vi.advanceTimersByTimeAsync(500);
  await client.stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(microphoneCalls(audioControl)).toBe(6);
});

test("a reopen that lands after a manual stop is closed again", async () => {
  vi.stubGlobal("WebSocket", FakeSocket);
  let grant!: (ok: boolean) => void;
  const audioControl = vi.fn<(on: boolean) => Promise<boolean>>(async () => true);
  const client = openParasloy({ audioControl }, vi.fn());
  await Promise.resolve();
  audioControl.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        grant = resolve;
      }),
  );
  client.device(DeviceConnectType.Disconnected);
  client.device(DeviceConnectType.Connected);
  await vi.waitFor(() => expect(microphoneCalls(audioControl)).toBe(2));
  const stopped = client.stop();
  grant(true);
  expect(await stopped).toBe(true);
  expect(audioControl.mock.calls.map(([on]) => on)).toEqual([true, true, false, false]);
});

const relink = (client: ReturnType<typeof openParasloy>) => {
  client.device(DeviceConnectType.Disconnected);
  client.device(DeviceConnectType.Connected);
};

test.each([false, true])(
  "a pending reopen from an older link (%s) neither retries nor starts the IMU",
  async (late) => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    let grant!: (ok: boolean) => void;
    const audioControl = vi.fn<(on: boolean) => Promise<boolean>>(async () => true);
    const imuControl = vi.fn(async () => true);
    const client = openParasloy({ audioControl, imuControl }, vi.fn());
    audioControl.mockImplementationOnce(() => new Promise<boolean>((resolve) => (grant = resolve)));
    relink(client); // A
    await vi.advanceTimersByTimeAsync(0);
    relink(client); // B waits in the queue behind A
    await vi.advanceTimersByTimeAsync(0);
    expect(microphoneCalls(audioControl)).toBe(2);
    grant(late);
    await vi.advanceTimersByTimeAsync(0);
    expect(microphoneCalls(audioControl)).toBe(3);
    expect(imuControl).toHaveBeenCalledTimes(1);
    // A would have retried after a second; B still waits for its PCM.
    await vi.advanceTimersByTimeAsync(2000);
    expect(microphoneCalls(audioControl)).toBe(3);
    client.handle({ audioEvent: frame() });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(microphoneCalls(audioControl)).toBe(3);
    expect(imuControl).toHaveBeenCalledTimes(2);
    await client.stop();
  },
);

test.each<[string, (client: ReturnType<typeof openParasloy>) => unknown, boolean[]]>([
  ["a stop", (client) => void client.stop(), [true, false]],
  ["a new loss", (client) => client.device(DeviceConnectType.Disconnected), [true]],
  [
    "a newer link",
    (client) => {
      relink(client);
      client.handle({ audioEvent: frame() });
    },
    // Only the newer link starts the IMU, once.
    [true, true],
  ],
])("an IMU start queued behind a pending one is void after %s", async (_, interrupt, expected) => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  let grant!: (ok: boolean) => void;
  const imuControl = vi
    .fn<(on: boolean) => Promise<boolean>>(async () => true)
    .mockImplementationOnce(() => new Promise<boolean>((resolve) => (grant = resolve)));
  const client = openParasloy({ audioControl: async () => true, imuControl }, vi.fn());
  const calls = () => imuControl.mock.calls.map(([on]) => on);
  relink(client);
  await vi.advanceTimersByTimeAsync(0);
  client.handle({ audioEvent: frame() });
  interrupt(client);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls()).toEqual([true]);
  grant(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls()).toEqual(expected);
  await client.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(calls().at(-1)).toBe(false);
  expect(calls().filter(Boolean)).toHaveLength(expected.filter(Boolean).length);
});

test("a granted reopen without whole glasses frames is tried three times, then says so", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const audioControl = vi.fn<(on: boolean) => Promise<boolean>>(async () => true);
  const show = vi.fn();
  const status = vi.fn();
  // The Android socket never opens: PCM proves the microphone without it.
  const client = openParasloy({ audioControl }, show, status);
  relink(client);
  for (let n = 0; n < 3; n++) {
    client.handle({
      audioEvent: new AudioEvent({
        source: AudioInputSource.Glasses,
        audioPcm: new Uint8Array(100),
      }),
    });
    client.handle({
      audioEvent: new AudioEvent({
        source: AudioInputSource.Phone,
        audioPcm: new Uint8Array(1600),
      }),
    });
    await vi.advanceTimersByTimeAsync(3000);
  }
  await vi.advanceTimersByTimeAsync(60_000);
  expect(microphoneCalls(audioControl)).toBe(4);
  expect(status.mock.lastCall![0]).toMatchObject({ microphoneFailed: true, framesPerSecond: 0 });
  expect(show.mock.lastCall![0]).toContain("Микрофон не вернулся");
  // Silence in a whole frame is sound.
  client.handle({
    audioEvent: new AudioEvent({
      source: AudioInputSource.Glasses,
      audioPcm: new Uint8Array(1600),
    }),
  });
  await vi.advanceTimersByTimeAsync(400);
  expect(status.mock.lastCall![0].microphoneFailed).toBeUndefined();
  expect(show.mock.lastCall![0]).not.toContain("Микрофон не вернулся");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(microphoneCalls(audioControl)).toBe(4);
  await client.stop();
});

test("the failure notice replaces captions left on screen", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const show = vi.fn();
  const client = openParasloy({ audioControl: async () => true }, show);
  const ws = FakeSocket.sockets[0];
  ws.open();
  publish(ws, said("t1", "Старая фраза"));
  await vi.advanceTimersByTimeAsync(250);
  expect(show.mock.lastCall![0]).toContain("Старая фраза");
  relink(client);
  for (let n = 0; n < 9; n++) {
    publish(ws, said("t1", "Старая фраза"));
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(show.mock.lastCall![0]).toContain("Микрофон не вернулся");
  await client.stop();
});

test("a new loss or a stop cancels the wait for PCM and the queued reopen", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  let grant!: (ok: boolean) => void;
  const audioControl = vi.fn<(on: boolean) => Promise<boolean>>(async () => true);
  const client = openParasloy({ audioControl }, vi.fn());
  relink(client);
  await vi.advanceTimersByTimeAsync(500);
  client.device(DeviceConnectType.Disconnected);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(microphoneCalls(audioControl)).toBe(2);
  audioControl.mockImplementationOnce(() => new Promise<boolean>((resolve) => (grant = resolve)));
  client.device(DeviceConnectType.Connected);
  await vi.advanceTimersByTimeAsync(0);
  relink(client);
  const stopped = client.stop();
  grant(true);
  expect(await stopped).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(audioControl.mock.calls.map(([on]) => on)).toEqual([true, true, true, false, false]);
});

// Android takes over with the phone's microphone while the glasses send no PCM.
test.each(["before", "after"])(
  "new speech from the phone microphone is shown when it arrives %s the retries end",
  async (when) => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const audioControl = vi.fn(async () => true);
    const show = vi.fn();
    const status = vi.fn();
    const client = openParasloy({ audioControl }, show, status);
    const screen = () => show.mock.lastCall![0] as string;
    let ws = FakeSocket.sockets[0];
    ws.open();
    const old = said("t1", "Старая фраза", false);
    client.handle({ audioEvent: frame() });
    publish(ws, old);
    await vi.advanceTimersByTimeAsync(300);
    relink(client);
    // Android repeats its latest snapshot every three seconds.
    for (let n = 0; n < 4; n++) {
      publish(ws, old, ...(when === "before" ? [said("t2", "С телефона")] : []));
      await vi.advanceTimersByTimeAsync(3000);
    }
    if (when === "after") {
      expect(screen()).toContain("Микрофон не вернулся");
      publish(ws, old, said("t2", "С телефона"));
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(screen()).toContain("С телефона");
    expect(screen()).not.toContain("Микрофон не вернулся");
    // The phone still says so: captions are not glasses PCM.
    expect(status.mock.lastCall![0]).toMatchObject({ microphoneFailed: true });
    expect(audioControl).toHaveBeenCalledTimes(4);

    // A new Android link replays history: nothing in it is new speech.
    client.clear();
    ws.close();
    await vi.advanceTimersByTimeAsync(500);
    ws = FakeSocket.sockets[1];
    ws.open();
    publish(ws);
    publish(ws, old, said("t2", "С телефона"));
    await vi.advanceTimersByTimeAsync(300);
    expect(screen()).toContain("Микрофон не вернулся");
    await client.stop();
  },
);

// Android's history comes back without a manual clear: nothing in it is new.
const redraws: [string, (ws: FakeSocket) => Promise<FakeSocket>][] = [
  [
    "a new link",
    async (ws) => {
      ws.close();
      await vi.advanceTimersByTimeAsync(500);
      const next = FakeSocket.sockets.at(-1)!;
      next.open();
      return next;
    },
  ],
  [
    "a stalled stream",
    async (ws) => {
      await vi.advanceTimersByTimeAsync(5400);
      return ws;
    },
  ],
  [
    "an empty snapshot",
    async (ws) => {
      publish(ws);
      return ws;
    },
  ],
];
const redrawCases = (["full", "compact"] as const).flatMap((layout) =>
  redraws.flatMap(([name, redraw]) =>
    (["before", "after"] as const).map((when) => [layout, name, when, redraw] as const),
  ),
);

test.each(redrawCases)(
  "%s: history replayed after %s keeps the microphone notice (phone speech %s the retries end)",
  async (layout, _, when, redraw) => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const show = vi.fn();
    const client = openParasloy({ audioControl: async () => true }, show, undefined, {
      ...defaults,
      layout,
    });
    const screen = () => show.mock.lastCall![0] as string;
    let ws = FakeSocket.sockets[0];
    ws.open();
    const t1 = said("t1", "Раз");
    const t2 = said("t2", "Два");
    publish(ws, t1);
    await vi.advanceTimersByTimeAsync(300);
    relink(client);
    if (when === "after") {
      for (let n = 0; n < 4; n++) {
        publish(ws, t1);
        await vi.advanceTimersByTimeAsync(3000);
      }
      expect(screen()).toContain("Микрофон не вернулся");
    }
    publish(ws, t1, t2);
    await vi.advanceTimersByTimeAsync(300);
    expect(screen()).toContain("Два");
    ws = await redraw(ws);
    for (let n = 0; n < 4; n++) {
      publish(ws, t1, t2);
      await vi.advanceTimersByTimeAsync(3000);
    }
    expect(screen()).toContain("Микрофон не вернулся");
    publish(ws, t1, t2, said("t3", "Три"));
    await vi.advanceTimersByTimeAsync(300);
    expect(screen()).toContain("Три");
    await client.stop();
  },
);

test.each(["full", "compact"] as const)(
  "%s: phone speech first heard after a new link is shown before and after the retries end",
  async (layout) => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const show = vi.fn();
    const client = openParasloy({ audioControl: async () => true }, show, undefined, {
      ...defaults,
      layout,
    });
    const screen = () => show.mock.lastCall![0] as string;
    let ws = FakeSocket.sockets[0];
    ws.open();
    publish(ws, said("t1", "Раз"));
    await vi.advanceTimersByTimeAsync(300);
    relink(client);
    ws.close();
    await vi.advanceTimersByTimeAsync(500);
    ws = FakeSocket.sockets[1];
    ws.open();
    // Spoken while the link was down: the glasses side never received it.
    const replay = [said("t1", "Раз"), said("t2", "Два")];
    for (let n = 0; n < 4; n++) {
      publish(ws, ...replay);
      await vi.advanceTimersByTimeAsync(3000);
    }
    expect(screen()).toContain("Два");
    publish(ws, ...replay, said("t3", "Три"));
    await vi.advanceTimersByTimeAsync(300);
    expect(screen()).toContain("Три");
    await client.stop();
  },
);

test.each([
  ["full", "compact"],
  ["compact", "full"],
] as const)(
  "%s: only words that have a row on screen replace the microphone notice, also in %s",
  async (first, second) => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const show = vi.fn();
    const client = openParasloy({ audioControl: async () => true }, show, undefined, {
      ...defaults,
      layout: first,
    });
    const screen = () => show.mock.lastCall![0] as string;
    const ws = FakeSocket.sockets[0];
    ws.open();
    const later = [said("t2", "Два"), said("t3", "Три"), said("t4", "Четыре")];
    let rows = [said("t1", "Раз", false), ...later];
    publish(ws, ...rows);
    await vi.advanceTimersByTimeAsync(300);
    relink(client);
    const repeat = async () => {
      for (let n = 0; n < 4; n++) {
        publish(ws, ...rows);
        await vi.advanceTimersByTimeAsync(3000);
      }
    };
    await repeat();
    expect(screen()).toContain("Микрофон не вернулся");
    // The oldest partial grows: three rows have already pushed it out.
    rows = [said("t1", "Раз и ещё", false), ...later];
    await repeat();
    const expectShown = (layout: "full" | "compact") => {
      if (layout === "full") expect(screen()).toContain("Раз и ещё");
      else expect(screen()).toContain("Микрофон не вернулся");
    };
    expectShown(first);
    for (const layout of [second, first, second]) {
      client.configure({ ...defaults, layout });
      await vi.advanceTimersByTimeAsync(300);
      expectShown(layout);
    }
    client.configure({ ...defaults, layout: "compact" });
    publish(ws, ...rows, said("t5", "Пять"));
    await vi.advanceTimersByTimeAsync(300);
    expect(screen()).toContain("Пять");
    expect(screen()).not.toContain("Раз");
    await client.stop();
  },
);

test.each([
  ["full", "compact"],
  ["compact", "full"],
] as const)(
  "%s: a blank reserved row does not replace the microphone notice, also in %s",
  async (first, second) => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const show = vi.fn();
    const client = openParasloy({ audioControl: async () => true }, show, undefined, {
      ...defaults,
      layout: first,
    });
    const screen = () => show.mock.lastCall![0] as string;
    const ws = FakeSocket.sockets[0];
    ws.open();
    const t1 = said("t1", "Давайте встретимся сегодня вечером у входа", false);
    const t2 = said("t2", "Подожди я сейчас проверю расписание и сразу перезвоню");
    publish(ws, t1, t2);
    await vi.advanceTimersByTimeAsync(300);
    relink(client);
    let rows = [t1, t2];
    const repeat = async () => {
      for (let n = 0; n < 4; n++) {
        publish(ws, ...rows);
        await vi.advanceTimersByTimeAsync(3000);
      }
    };
    await repeat();
    expect(screen()).toContain("Микрофон не вернулся");
    // Three rows kept only the second line of t1, and the shorter words leave it blank.
    rows = [said("t1", "Давайте встретимся сегодня вечером", false), t2];
    await repeat();
    const expectShown = (layout: "full" | "compact") => {
      if (layout === "full") expect(screen()).toContain("Давайте встретимся сегодня вечером");
      else expect(screen()).toContain("Микрофон не вернулся");
    };
    expectShown(first);
    for (const layout of [second, first, second]) {
      client.configure({ ...defaults, layout });
      await vi.advanceTimersByTimeAsync(300);
      expectShown(layout);
    }
    // The blank row stays reserved and the cursor stays on the latest turn.
    client.configure({ ...defaults, layout: "compact" });
    publish(ws, ...rows, said("t3", "Три"));
    await vi.advanceTimersByTimeAsync(300);
    const lines = screen().split("\n");
    expect(lines.map((line) => line.split("\t")[1] ?? "")).toEqual([
      expect.stringContaining("перезвоню"),
      "Три",
      expect.stringContaining("Подожди"),
    ]);
    expect(lines.findIndex((line) => line.startsWith("› "))).toBe(1);
    await client.stop();
  },
);

test("an ACK or a repeat of old speech does not replace the microphone notice", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const show = vi.fn();
  const status = vi.fn();
  const client = openParasloy({ audioControl: async () => true }, show, status);
  const screen = () => show.mock.lastCall![0] as string;
  let ws = FakeSocket.sockets[0];
  ws.open();
  publish(ws, said("t1", "Раз"), said("t2", "Встретимся в пять", false));
  await vi.advanceTimersByTimeAsync(300);
  relink(client);
  await vi.advanceTimersByTimeAsync(5000);
  // The link flaps: speech from before the first break is still old.
  relink(client);
  await vi.advanceTimersByTimeAsync(10_000);
  const replay = [said("t1", "Раз."), said("t2", "Встретимся в 5.")];
  const acked = () =>
    ws.onmessage?.({ data: JSON.stringify({ version: 1, diagId: 7, captions: replay }) });
  acked();
  await vi.advanceTimersByTimeAsync(300);
  ws.close();
  await vi.advanceTimersByTimeAsync(500);
  ws = FakeSocket.sockets[1];
  ws.open();
  acked();
  await vi.advanceTimersByTimeAsync(300);
  expect(screen()).toContain("Микрофон не вернулся");
  expect(status.mock.lastCall![0]).toMatchObject({ microphoneFailed: true });
  // The same turn growing is speech the phone heard.
  publish(ws, said("t1", "Раз."), said("t2", "Встретимся в 5 у входа"));
  await vi.advanceTimersByTimeAsync(300);
  expect(screen()).toContain("у входа");
  // Hidden own speech is not a caption to show.
  client.configure({ ...defaults, self: false });
  await vi.advanceTimersByTimeAsync(300);
  expect(screen()).toContain("Микрофон не вернулся");
  await client.stop();
});
