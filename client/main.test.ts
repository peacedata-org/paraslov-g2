import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  DeviceConnectType,
  DeviceInfo,
  DeviceModel,
  DeviceStatus,
  OsEventTypeList,
  type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import { defaults } from "../src/lab/preferences";

const host = vi.hoisted(() => ({ bridge: undefined as unknown, tap: "pause" }));
vi.mock("@evenrealities/even_hub_sdk", async (original) => ({
  ...(await original<object>()),
  waitForEvenAppBridge: async () => host.bridge,
}));
vi.mock("./display", () => ({
  createDisplay: async () => ({ post() {}, refresh() {}, async idle() {}, stop() {} }),
}));
vi.mock("./settings", () => ({
  setupSettings: () => ({
    current: () => ({ ...defaults, tap: host.tap }),
    async connect() {},
    close() {},
  }),
}));

type Node = { textContent: string; onclick?: () => void };
let nodes: Map<string, Node>;
let pagehide: () => void;
const node = (id: string) => {
  if (!nodes.has(id))
    nodes.set(id, Object.assign({ textContent: "", toggleAttribute() {} }, { onclick: undefined }));
  return nodes.get(id)!;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  nodes = new Map();
  vi.stubGlobal("document", {
    visibilityState: "visible",
    getElementById: node,
    querySelector: (selector: string) => node(selector.slice(1)),
  });
  vi.stubGlobal("window", {
    addEventListener: (_: string, listener: () => void) => (pagehide = listener),
  });
  vi.stubGlobal(
    "WebSocket",
    class {
      static OPEN = 1;
      readyState = 0;
      close() {}
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const glasses = () =>
  new DeviceInfo({
    model: DeviceModel.G2,
    sn: "g2",
    status: new DeviceStatus({ sn: "g2", connectType: DeviceConnectType.Connected }),
  });

async function launch(getDeviceInfo: () => Promise<DeviceInfo | null> = async () => glasses()) {
  let device!: (status: DeviceStatus) => void;
  let event!: (value: EvenHubEvent) => void;
  const bridge = {
    getDeviceInfo,
    audioControl: vi.fn<(on: boolean) => Promise<boolean>>(async () => true),
    imuControl: vi.fn(async () => true),
    shutDownPageContainer: vi.fn(async () => true),
    offStatus: vi.fn(),
    offEvents: vi.fn(),
    onDeviceStatusChanged(callback: typeof device) {
      device = callback;
      return bridge.offStatus;
    },
    onEvenHubEvent(callback: typeof event) {
      event = callback;
      return bridge.offEvents;
    },
  };
  host.bridge = bridge;
  await import("./main");
  await vi.advanceTimersByTimeAsync(0);
  return {
    bridge,
    opens: () => bridge.audioControl.mock.calls.filter(([on]) => on).length,
    async relink(sn = "g2") {
      device(new DeviceStatus({ sn, connectType: DeviceConnectType.Disconnected }));
      device(new DeviceStatus({ sn, connectType: DeviceConnectType.Connected }));
      await vi.advanceTimersByTimeAsync(0);
    },
    async system(eventType?: OsEventTypeList) {
      event({ sysEvent: { eventType } } as EvenHubEvent);
      await vi.advanceTimersByTimeAsync(400);
    },
  };
}

test("only the confirmed glasses reopen the microphone", async () => {
  const app = await launch();
  await app.relink("ring");
  expect(app.opens()).toBe(1);
  await app.relink();
  expect(app.opens()).toBe(2);
});

test.each<[string, () => Promise<DeviceInfo | null>]>([
  ["pending", () => new Promise(() => {})],
  ["null", async () => null],
  ["rejected", () => Promise.reject(new Error("no device"))],
  ["a ring", async () => new DeviceInfo({ model: DeviceModel.Ring1, sn: "g2" })],
])("no status is trusted when the device info is %s", async (_, info) => {
  const app = await launch(info);
  await app.relink();
  await app.relink("ring");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(app.opens()).toBe(1);
});

test("the phone says when the microphone did not return", async () => {
  const app = await launch();
  await app.relink();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(app.opens()).toBe(4);
  expect(node("title").textContent).toBe("Микрофон не вернулся");
  expect(node("hint").textContent).toContain("Перезапустите плагин");
});

test("a paused conversation stays closed when the glasses return", async () => {
  const app = await launch();
  await app.relink();
  await app.system(OsEventTypeList.CLICK_EVENT);
  expect(node("title").textContent).toBe("На паузе");
  await app.relink();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(app.opens()).toBe(2);
});

test.each<[string, (app: Awaited<ReturnType<typeof launch>>) => unknown]>([
  ["a double tap", (app) => app.system(OsEventTypeList.DOUBLE_CLICK_EVENT)],
  ["the stop button", () => node("stop").onclick!()],
  ["a system exit", (app) => app.system(OsEventTypeList.SYSTEM_EXIT_EVENT)],
  ["pagehide", () => pagehide()],
])("%s unsubscribes both handlers and ends recovery", async (_, exit) => {
  const app = await launch();
  await app.relink();
  await exit(app);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(app.bridge.offStatus).toHaveBeenCalledOnce();
  expect(app.bridge.offEvents).toHaveBeenCalledOnce();
  expect(app.opens()).toBe(2);
});
