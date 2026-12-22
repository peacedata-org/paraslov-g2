import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  DeviceConnectType,
  DeviceInfo,
  DeviceModel,
  DeviceStatus,
  OsEventTypeList,
  type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import { defaults } from "../src/lab/preferences";

const host = vi.hoisted(() => ({
  bridge: undefined as unknown,
  tap: "pause",
  displayError: () => {},
  displayStops: 0,
}));
vi.mock("@evenrealities/even_hub_sdk", async (original) => ({
  ...(await original<object>()),
  waitForEvenAppBridge: async () => host.bridge,
}));
vi.mock("./display", () => ({
  createDisplay: async (_bridge: unknown, _initial: string, onError: () => void) => {
    host.displayError = onError;
    return { post() {}, refresh() {}, async idle() {}, stop: () => (host.displayStops += 1) };
  },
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
  host.displayStops = 0;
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
    tapNow() {
      event({ sysEvent: { eventType: OsEventTypeList.CLICK_EVENT } } as EvenHubEvent);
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
  ["a G1", async () => new DeviceInfo({ model: DeviceModel.G1, sn: "g2" })],
  // The SDK reads both of these as a G1.
  ["an unknown model", async () => DeviceInfo.fromJson({ model: "x", sn: "g2" })],
  ["without a model", async () => DeviceInfo.fromJson({ sn: "g2" })],
  ["a G2 without a serial number", async () => new DeviceInfo({ model: DeviceModel.G2, sn: "" })],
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

test("a display error keeps the restart advice while there is no sound", async () => {
  const app = await launch();
  host.displayError();
  expect(node("hint").textContent).toContain("Не удалось обновить текст");
  await app.relink();
  await vi.advanceTimersByTimeAsync(10_000);
  host.displayError();
  expect(node("hint").textContent).toContain("Перезапустите плагин");
  // The advice belongs to the running conversation only.
  await app.system(OsEventTypeList.CLICK_EVENT);
  host.displayError();
  expect(node("hint").textContent).toContain("Не удалось обновить текст");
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

type App = Awaited<ReturnType<typeof launch>>;
const tap = (app: App) => app.system(OsEventTypeList.CLICK_EVENT);
// Everything that could still ask for the microphone after the conversation ended.
async function tryToResume(app: App) {
  await tap(app);
  await tap(app);
  node("resume").onclick!();
  await app.relink();
  await vi.advanceTimersByTimeAsync(10_000);
}

const failures: [string, () => Promise<boolean>][] = [
  ["refused", async () => false],
  ["rejected", () => Promise.reject(new Error("close failed"))],
];
describe.each(failures)("a %s page close", (_, fail) => {
  test.each(["active", "paused"])(
    "never restarts a conversation ended while %s, and can be retried",
    async (state) => {
      const app = await launch();
      if (state === "paused") await tap(app);
      app.bridge.shutDownPageContainer.mockImplementationOnce(fail);
      node("stop").onclick!();
      await vi.advanceTimersByTimeAsync(0);
      expect(node("stop").textContent).toBe("Закрыть плагин");
      await tryToResume(app);
      expect(app.opens()).toBe(1);
      expect(node("title").textContent).toBe("Разговор завершён");
      node("stop").onclick!();
      await vi.advanceTimersByTimeAsync(0);
      expect(app.bridge.shutDownPageContainer).toHaveBeenCalledTimes(2);
      expect(app.bridge.offEvents).toHaveBeenCalledOnce();
    },
  );
});

test("an unconfirmed microphone close allows only repeating the stop", async () => {
  const app = await launch();
  app.bridge.audioControl.mockImplementation(async (on) => on);
  app.bridge.shutDownPageContainer.mockImplementationOnce(async () => false);
  await app.system(OsEventTypeList.DOUBLE_CLICK_EVENT);
  expect(node("stop").textContent).toBe("Повторить остановку");
  await tryToResume(app);
  expect(app.opens()).toBe(1);
  expect(node("title").textContent).toBe("Проверьте микрофон");
  const closes = () => app.bridge.audioControl.mock.calls.filter(([on]) => !on).length;
  const before = closes();
  await app.system(OsEventTypeList.DOUBLE_CLICK_EVENT);
  expect(closes()).toBeGreaterThan(before);
  expect(app.bridge.shutDownPageContainer).toHaveBeenCalledTimes(2);
});

test("a hanging page close ignores taps, resume and returning glasses", async () => {
  const app = await launch();
  await tap(app);
  app.bridge.shutDownPageContainer.mockImplementationOnce(() => new Promise<boolean>(() => {}));
  node("stop").onclick!();
  await tryToResume(app);
  expect(app.opens()).toBe(1);
});

test("callbacks that land after the stop button do not bring the conversation back", async () => {
  const app = await launch();
  let closeMicrophone!: (ok: boolean) => void;
  app.bridge.audioControl.mockImplementationOnce(
    () => new Promise<boolean>((resolve) => (closeMicrophone = resolve)),
  );
  app.bridge.shutDownPageContainer.mockImplementationOnce(async () => false);
  // The pause is still waiting for the microphone, and one more tap for its timer.
  await tap(app);
  app.tapNow();
  node("stop").onclick!();
  closeMicrophone(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(node("title").textContent).toBe("Разговор завершён");
  await tryToResume(app);
  expect(app.opens()).toBe(1);
});

type Close = { resolve: (ok: boolean) => void; reject: (error: Error) => void };
const closes: [string, (close: Close) => void][] = [
  ["stays pending", () => {}],
  ["is then refused", (close) => close.resolve(false)],
  ["is then rejected", (close) => close.reject(new Error("close failed"))],
];
describe.each(closes)("pagehide during a page close that %s", (name, settle) => {
  test.each([true, false])(
    "unsubscribes at once and keeps the microphone off (stop confirmed: %s)",
    async (confirmed) => {
      const app = await launch();
      app.bridge.audioControl.mockImplementation(async (on) => on || confirmed);
      let close!: Close;
      app.bridge.shutDownPageContainer.mockImplementationOnce(
        () => new Promise<boolean>((resolve, reject) => (close = { resolve, reject })),
      );
      node("stop").onclick!();
      await vi.advanceTimersByTimeAsync(0);
      pagehide();
      expect(app.bridge.offStatus).toHaveBeenCalledOnce();
      expect(app.bridge.offEvents).toHaveBeenCalledOnce();
      settle(close);
      await tryToResume(app);
      expect(app.opens()).toBe(1);
      expect(app.bridge.offStatus).toHaveBeenCalledOnce();
      expect(app.bridge.offEvents).toHaveBeenCalledOnce();
      // Nothing is left to retry on a page that is gone.
      expect(host.displayStops).toBe(name === "stays pending" ? 0 : 1);
    },
  );
});

test("pagehide unsubscribes while the microphone close is still pending", async () => {
  const app = await launch();
  app.bridge.audioControl.mockImplementation((on) =>
    on ? Promise.resolve(true) : new Promise<boolean>(() => {}),
  );
  node("stop").onclick!();
  pagehide();
  expect(app.bridge.offStatus).toHaveBeenCalledOnce();
  expect(app.bridge.offEvents).toHaveBeenCalledOnce();
});
