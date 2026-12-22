import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  DeviceConnectType,
  DeviceInfo,
  DeviceModel,
  DeviceStatus,
  ImageRawDataUpdateResult,
  OsEventTypeList,
  StartUpPageCreateResult,
  type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import { defaults } from "../src/lab/preferences";

// The real main, display and session together; only the host is fake.
const host = vi.hoisted(() => ({ bridge: undefined as unknown, settings: {} }));
vi.mock("@evenrealities/even_hub_sdk", async (original) => ({
  ...(await original<object>()),
  waitForEvenAppBridge: async () => host.bridge,
}));
vi.mock("./speakers", async (original) => ({
  ...(await original<object>()),
  badgeImage: () => new Uint8Array(1),
}));
vi.mock("./settings", () => ({
  setupSettings: () => ({
    current: () => host.settings,
    async connect() {},
    close() {},
  }),
}));

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket;
  readyState = 0;
  bufferedAmount = 0;
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor() {
    FakeSocket.last = this;
  }
  send() {}
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  const node = () => ({ textContent: "", toggleAttribute() {} });
  vi.stubGlobal("document", {
    visibilityState: "visible",
    getElementById: node,
    querySelector: node,
  });
  vi.stubGlobal("window", { addEventListener() {} });
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const said = (text: string) => ({
  turnId: "t1",
  text,
  speakerName: "Я",
  isFinal: false,
  uncertain: false,
  overlap: false,
  speakerChange: false,
});
const publish = (...captions: object[]) =>
  FakeSocket.last.onmessage?.({ data: JSON.stringify({ version: 1, captions }) });

async function launch(settings: object) {
  host.settings = { ...defaults, ...settings };
  let device!: (status: DeviceStatus) => void;
  let event!: (value: EvenHubEvent) => void;
  // Every text that left for the glasses, in order.
  const writes: string[] = [];
  let held: ((ok: boolean) => void) | undefined;
  let holding = false;
  host.bridge = {
    getDeviceInfo: async () => new DeviceInfo({ model: DeviceModel.G2, sn: "g2" }),
    audioControl: async () => true,
    imuControl: async () => true,
    shutDownPageContainer: async () => true,
    createStartUpPageContainer: async () => StartUpPageCreateResult.success,
    rebuildPageContainer: async (page: { textObject: { content: string }[] }) => {
      writes.push(page.textObject.map((line) => line.content).join("\n"));
      return true;
    },
    textContainerUpgrade: async (change: { content: string }) => {
      writes.push(change.content);
      if (!holding) return true;
      holding = false;
      return new Promise<boolean>((resolve) => (held = resolve));
    },
    updateImageRawData: async () => ImageRawDataUpdateResult.success,
    onDeviceStatusChanged(callback: typeof device) {
      device = callback;
      return () => {};
    },
    onEvenHubEvent(callback: typeof event) {
      event = callback;
      return () => {};
    },
  };
  await import("./main");
  await vi.advanceTimersByTimeAsync(0);
  FakeSocket.last.readyState = 1;
  FakeSocket.last.onopen?.();
  const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  return {
    writes,
    wait,
    hold: () => (holding = true),
    release: () => held!(true),
    relink() {
      for (const connectType of [DeviceConnectType.Disconnected, DeviceConnectType.Connected])
        device(new DeviceStatus({ sn: "g2", connectType }));
    },
    tap: () => event({ sysEvent: { eventType: OsEventTypeList.CLICK_EVENT } } as EvenHubEvent),
  };
}

type App = Awaited<ReturnType<typeof launch>>;
const clears: [string, object, (app: App) => unknown][] = [
  ["an empty snapshot", {}, () => publish()],
  ["a lost Android link", {}, () => FakeSocket.last.close()],
  [
    "a stalled snapshot stream",
    {},
    async (app) => {
      await app.wait(5400);
    },
  ],
  [
    "the silence timer",
    { clear: 30 },
    async (app) => {
      for (let n = 0; n < 8; n++) {
        publish(said("Секрет"), said("Секрет дальше"));
        await app.wait(4000);
      }
    },
  ],
  [
    "a tap",
    { tap: "clear" },
    async (app) => {
      app.tap();
      await app.wait(320);
    },
  ],
];

const cases = (["full", "compact"] as const).flatMap((layout) =>
  clears.map(([name, settings, clear]) => [layout, name, settings, clear] as const),
);

test.each(cases)(
  "%s: %s during a pending write is never repainted by a returning link",
  async (layout, _, settings, clear) => {
    const app = await launch({ ...settings, layout });
    publish(said("Секрет"));
    await app.wait(300);
    app.hold();
    publish(said("Секрет"), said("Секрет дальше"));
    await app.wait(300);
    await clear(app);
    const before = app.writes.length;
    app.relink();
    await app.wait();
    app.release();
    await app.wait(1000);
    const after = app.writes.slice(before);
    expect(after.length).toBeGreaterThan(0);
    expect(after.join("\n")).not.toContain("Секрет");
    // New speech still arrives.
    publish(said("Секрет"), said("Секрет дальше"), { ...said("Новое"), turnId: "t2" });
    await app.wait(600);
    expect(app.writes.slice(before).join("\n")).toContain("Новое");
  },
);

test.each(["full", "compact"])(
  "%s: an empty snapshot inside the repaint throttle is not repainted by a returning link",
  async (layout) => {
    const app = await launch({ layout });
    await app.wait(600);
    publish(said("Секрет"));
    await app.wait(20);
    expect(app.writes.join("\n")).toContain("Секрет");
    publish();
    const before = app.writes.length;
    app.relink();
    await app.wait(1000);
    expect(app.writes.slice(before).join("\n")).not.toContain("Секрет");
  },
);
