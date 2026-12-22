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
const host = vi.hoisted(() => ({
  bridge: undefined as unknown,
  settings: {},
  change: undefined as unknown as (value: unknown) => void,
}));
vi.mock("@evenrealities/even_hub_sdk", async (original) => ({
  ...(await original<object>()),
  waitForEvenAppBridge: async () => host.bridge,
}));
vi.mock("./speakers", async (original) => ({
  ...(await original<object>()),
  badgeImage: () => new Uint8Array(1),
}));
vi.mock("./settings", () => ({
  setupSettings: (change: (value: unknown) => void) => {
    host.change = change;
    return { current: () => host.settings, async connect() {}, close() {} };
  },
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
  // What the glasses hold now, and the caption rows of every rebuilt page.
  let screen: string[] = [];
  const pages: number[] = [];
  let held: ((ok: boolean) => void) | undefined;
  let holding = false;
  host.bridge = {
    getDeviceInfo: async () => new DeviceInfo({ model: DeviceModel.G2, sn: "g2" }),
    audioControl: async () => true,
    imuControl: async () => true,
    shutDownPageContainer: async () => true,
    createStartUpPageContainer: async () => StartUpPageCreateResult.success,
    rebuildPageContainer: async (page: { textObject: { content: string }[] }) => {
      screen = page.textObject.map((line) => line.content);
      pages.push(screen.length);
      writes.push(screen.join("\n"));
      return true;
    },
    textContainerUpgrade: async (change: { containerID: number; content: string }) => {
      screen[change.containerID - 1] = change.content;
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
    pages,
    screen: () => screen.join("\n"),
    change(settings: object) {
      host.settings = { ...(host.settings as object), ...settings };
      host.change(host.settings);
    },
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

const turn = (turnId: string | undefined, speakerName: string, text: string, extra = {}) => ({
  ...said(text),
  turnId,
  speakerName,
  speaker: speakerName === "Я" ? { kind: "self" } : { kind: "contact", id: speakerName },
  ...extra,
});
const kept = turn("t1", "Борис", "Остаётся");
const secrets = (name: string, extra = {}, ids: (string | undefined)[] = ["t2", "t3"]) => [
  turn(ids[0], name, "Секрет раз", extra),
  turn(ids[1], name, "Секрет два", extra),
];
type Layout = "full" | "compact";
const rowsOf = { full: 8, compact: 3 };
const revocations: {
  name: string;
  settings?: object;
  visible: object[];
  revoke: (app: App, layout: Layout) => unknown;
  switches?: boolean;
}[] = [
  {
    name: "own speech turned off",
    visible: secrets("Я"),
    revoke: (app) => app.change({ self: false }),
  },
  {
    name: "own speech turned off after a waiting snapshot dropped it",
    visible: secrets("Я"),
    revoke: (app) => {
      publish(kept);
      app.change({ self: false });
    },
  },
  {
    name: "own speech turned off with a layout switch",
    visible: secrets("Я"),
    revoke: (app, layout) =>
      app.change({ self: false, layout: layout === "full" ? "compact" : "full" }),
    switches: true,
  },
  {
    name: "a muted voice",
    visible: secrets("Анна"),
    revoke: () => publish(kept, ...secrets("Анна", { muted: true })),
  },
  {
    name: "a muted voice without turn IDs",
    visible: secrets("Анна", {}, []),
    revoke: () => publish(kept, ...secrets("Анна", { muted: true }, [])),
  },
  {
    name: "a muted voice under new turn IDs",
    visible: secrets("Анна"),
    revoke: () => publish(kept, ...secrets("Анна", { muted: true }, ["t4", "t5"])),
  },
  {
    name: "a voice recognized as hidden own speech",
    settings: { self: false },
    visible: secrets("Анна"),
    revoke: () => publish(kept, ...secrets("Анна", { speaker: { kind: "self" } })),
  },
];
const revocationCases = (["full", "compact"] as const).flatMap((layout) =>
  revocations.flatMap((revocation) =>
    ["a pending write", "the repaint throttle"].flatMap((during) =>
      [true, false].map((relink) => ({ layout, during, relink, ...revocation })),
    ),
  ),
);

test.each(revocationCases)(
  "$layout: $name during $during is never sent again (returning link: $relink)",
  async ({ layout, during, relink, settings, visible, revoke, switches }) => {
    const app = await launch({ ...settings, layout });
    publish(kept);
    // Past the throttle: the next snapshot is painted at once.
    await app.wait(600);
    if (during === "a pending write") {
      app.hold();
      publish(kept, ...visible);
      await app.wait(300);
    } else {
      publish(kept, ...visible);
      await app.wait(20);
      // A newer partial that the throttle still holds back.
      publish({ ...kept, text: "Остаётся тут" }, ...visible);
    }
    expect(app.writes.join("\n")).toContain("Секрет");
    const before = app.writes.length;
    revoke(app, layout);
    if (relink) app.relink();
    await app.wait();
    if (during === "a pending write") app.release();
    await app.wait(1000);
    expect(app.writes.slice(before).join("\n")).not.toContain("Секрет");
    expect(app.screen()).not.toContain("Секрет");
    expect(app.screen()).toContain("Остаётся");
    const shown = switches ? (layout === "full" ? "compact" : "full") : layout;
    expect(app.pages.at(-1)).toBe(rowsOf[shown]);
  },
);

test.each(["full", "compact"])(
  "%s: speech that was never on screen does not bypass the repaint throttle",
  async (layout) => {
    const app = await launch({ layout, self: false });
    publish(kept);
    await app.wait(600);
    publish({ ...kept, text: "Остаётся тут" });
    await app.wait(20);
    const before = app.writes.length;
    publish(
      { ...kept, text: "Остаётся тут же" },
      ...secrets("Я"),
      ...secrets("Анна", { muted: true }, ["t4", "t5"]),
    );
    await app.wait(100);
    expect(app.writes).toHaveLength(before);
    await app.wait(200);
    expect(app.screen()).toContain("тут же");
    expect(app.writes.join("\n")).not.toContain("Секрет");
  },
);
