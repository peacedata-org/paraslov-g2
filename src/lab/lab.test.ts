import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  AudioInputSource,
  ImageRawDataUpdateResult,
  OsEventTypeList as E,
  StartUpPageCreateResult,
  Sys_ItemEvent,
  type EvenHubEvent,
  type EvenAppBridge,
} from "@evenrealities/even_hub_sdk";
import { showBitmap } from "./bitmap";
import { decodeSnapshot, formatCaptions } from "./captions";
import { dialogue } from "./dialogue";
import { latest, startLab } from "./lab";

afterEach(() => vi.useRealTimers());

test("all synthetic UI snapshots fit eight lines, replace partials and clear on retraction", () => {
  for (const captions of dialogue) {
    const parsed = decodeSnapshot(JSON.stringify({ version: 1, captions }));
    expect(parsed).toEqual(captions);
    expect(formatCaptions(parsed!).split("\n").length).toBeLessThanOrEqual(8);
  }
  expect(formatCaptions(dialogue[0])).toContain("…");
  expect(formatCaptions([])).not.toContain("Анна");
  const row = { ...dialogue[0][0], speakerName: "PRIVATE", text: "x".repeat(500), overlap: true };
  expect(formatCaptions([row])).not.toContain("PRIVATE");
  expect(formatCaptions([{ ...row, overlap: false, uncertain: true }])).not.toContain("PRIVATE");
  expect(formatCaptions([row, row, row]).split("\n")).toHaveLength(8);
});

test("rejects malformed, oversized or incompatible bridge frames", () => {
  for (const input of [
    null,
    "{",
    " ".repeat(13000),
    JSON.stringify({ version: 2, captions: [] }),
    JSON.stringify({ version: 1, captions: [{ text: "bad" }] }),
    JSON.stringify({
      version: 1,
      captions: [{ ...dialogue[0][0], icon: 99, speaker: { kind: "x" } }],
    }),
  ]) {
    expect(decodeSnapshot(input)).toBeNull();
  }
});

test("no queue grows during slow BLE; only latest pending line wins", async () => {
  let done!: () => void;
  const send = vi
    .fn(async () => {})
    .mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          done = r;
        }),
    );
  const stream = latest(send, vi.fn());
  stream.post("A");
  stream.post("B");
  stream.post("C");
  expect(send).toHaveBeenCalledOnce();
  done();
  await vi.waitFor(() => expect(send.mock.calls).toEqual([["A"], ["C"]]));
  stream.stop();
  stream.post("D");
  expect(send).toHaveBeenCalledTimes(2);
});

test("large script sends a single changed quadrant and skips exact repeats", async () => {
  const bridge = {
    rebuildPageContainer: vi.fn(async () => true),
    updateImageRawData: vi
      .fn<EvenAppBridge["updateImageRawData"]>()
      .mockResolvedValue(ImageRawDataUpdateResult.success),
  };
  const previous = [0, 1, 2, 3].map((n) => Uint8Array.of(n));
  const current = previous.map((chunk) => chunk.slice());
  current[2][0] = 9;
  expect(await showBitmap(bridge, current, true, () => false, previous)).toBe(true);
  expect(await showBitmap(bridge, current, true, () => false, current)).toBe(true);
  expect(bridge.updateImageRawData).toHaveBeenCalledOnce();
  expect(bridge.updateImageRawData.mock.calls[0][0].containerID).toBe(4);
  expect(bridge.rebuildPageContainer).not.toHaveBeenCalled();
});

test("menu does not open mic on entry, releases on background and supports native exit", async () => {
  vi.useFakeTimers();
  let emit!: (event: EvenHubEvent) => void;
  const audioControl = vi.fn(async () => true);
  const exit = vi.fn(async () => true);
  const report = vi.fn();
  await startLab(
    {
      audioControl,
      createStartUpPageContainer: async () => StartUpPageCreateResult.success,
      rebuildPageContainer: async () => true,
      textContainerUpgrade: async () => true,
      updateImageRawData: async () => ImageRawDataUpdateResult.success,
      shutDownPageContainer: exit,
      onEvenHubEvent(fn) {
        emit = fn;
        return vi.fn();
      },
    },
    report,
  );
  async function press(eventType?: E) {
    emit({ sysEvent: new Sys_ItemEvent({ eventType }) });
    await vi.advanceTimersByTimeAsync(0);
  }
  await press(E.SCROLL_BOTTOM_EVENT);
  await press();
  expect(audioControl).not.toHaveBeenCalled();
  await press();
  expect(audioControl).toHaveBeenCalledWith(true, AudioInputSource.Glasses);
  await press(E.FOREGROUND_EXIT_EVENT);
  await press(E.FOREGROUND_ENTER_EVENT);
  expect(audioControl.mock.calls).toEqual([[true, AudioInputSource.Glasses], [false]]);
  await press(E.DOUBLE_CLICK_EVENT);
  expect(exit).toHaveBeenCalledOnce();
});
