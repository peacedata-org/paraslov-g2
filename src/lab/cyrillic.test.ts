import {
  evenHubEventFromJson,
  ImageRawDataUpdateResult,
  type EvenHubEvent,
  OsEventTypeList as Event,
  StartUpPageCreateResult,
  Sys_ItemEvent,
  Text_ItemEvent,
  type EvenAppBridge,
} from "@evenrealities/even_hub_sdk";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { runCaptionTest, samples, lineSamples, sizeSamples, type TestMode } from "./cyrillic";
import * as bitmap from "./bitmap";

async function setup(result = StartUpPageCreateResult.success, mode: TestMode = "captions") {
  let emit!: (event: EvenHubEvent) => void;
  const unsubscribe = vi.fn();
  const report = vi.fn();
  const update = vi.fn<EvenAppBridge["textContainerUpgrade"]>().mockResolvedValue(true);
  const rebuild = vi.fn<EvenAppBridge["rebuildPageContainer"]>().mockResolvedValue(true);
  const image = vi
    .fn<EvenAppBridge["updateImageRawData"]>()
    .mockResolvedValue(ImageRawDataUpdateResult.success);
  const exit = vi.fn(async () => true);
  const create = vi.fn<EvenAppBridge["createStartUpPageContainer"]>().mockResolvedValue(result);
  await runCaptionTest(
    {
      createStartUpPageContainer: create,
      rebuildPageContainer: rebuild,
      updateImageRawData: image,
      onEvenHubEvent(callback) {
        emit = callback;
        return unsubscribe;
      },
      textContainerUpgrade: update,
      shutDownPageContainer: exit,
    },
    report,
    mode,
  );
  return { emit, create, update, exit, unsubscribe, report, rebuild, image };
}

afterEach(() => vi.restoreAllMocks());

function mockTiles() {
  return vi
    .spyOn(bitmap, "rasterize")
    .mockImplementation(() => Array.from({ length: 4 }, (_, i) => new Uint8Array([i])));
}

const tap = evenHubEventFromJson({ type: "sysEvent", jsonData: { eventSource: 1 } });
const doubleTap = { sysEvent: new Sys_ItemEvent({ eventType: Event.DOUBLE_CLICK_EVENT }) };

test("sizes cycle from native to 28 and 36 px with a shared four-tile layout", async () => {
  const render = mockTiles();
  const { emit, create, rebuild, image, report } = await setup(
    StartUpPageCreateResult.success,
    "sizes",
  );
  expect(create.mock.calls[0][0].textObject).toHaveLength(8);
  for (const index of [1, 2, 0]) {
    emit(tap);
    await vi.waitFor(() =>
      expect(report).toHaveBeenLastCalledWith(expect.any(String), sizeSamples[index]),
    );
  }
  expect(render.mock.calls).toEqual([
    [sizeSamples[1], 28],
    [sizeSamples[2], 36],
  ]);
  expect(rebuild).toHaveBeenCalledTimes(2);
  const page = rebuild.mock.calls[0][0];
  expect(page.textObject).toMatchObject([{ isEventCapture: 1 }]);
  expect(page.imageObject).toHaveLength(4);
  expect(image.mock.calls.map(([args]) => args.containerID)).toEqual([2, 3, 4, 5, 2, 3, 4, 5]);
  expect(rebuild.mock.lastCall?.[0].textObject).toHaveLength(8);
});

test("recovers native text if the device rejects a tile", async () => {
  const render = mockTiles();
  const { emit, rebuild, image, report } = await setup(StartUpPageCreateResult.success, "sizes");
  image.mockResolvedValueOnce(ImageRawDataUpdateResult.sendFailed);
  emit(tap);
  await vi.waitFor(() =>
    expect(report).toHaveBeenLastCalledWith(expect.stringContaining("Restored"), sizeSamples[0]),
  );
  expect(render).toHaveBeenCalledOnce();
  expect(image).toHaveBeenCalledOnce();
  expect(rebuild.mock.lastCall?.[0].textObject).toHaveLength(8);
});

test("full-height ruler alternates between one block and eight equal slots with one tap target", async () => {
  const { emit, create, rebuild, report, update } = await setup(
    StartUpPageCreateResult.success,
    "lines",
  );
  const page = create.mock.calls[0][0];
  expect(page.textObject).toMatchObject([{ yPosition: 0, height: 288, content: lineSamples[0] }]);
  expect(lineSamples[0].split("\n")).toHaveLength(12);
  emit(tap);
  await vi.waitFor(() =>
    expect(report).toHaveBeenLastCalledWith(expect.any(String), lineSamples[1]),
  );
  const rows = rebuild.mock.calls[0][0].textObject!;
  expect(rows).toHaveLength(8);
  expect(rows.filter((row) => row.isEventCapture === 1)).toHaveLength(1);
  expect(new Set(rows.map((row) => row.containerID)).size).toBe(8);
  expect(rows.map((row) => row.content).join("\n")).toBe(lineSamples[1]);
  rows.forEach((row, i) => expect(row).toMatchObject({ yPosition: 36 * i, height: 36 }));
  emit(tap);
  expect(rebuild.mock.lastCall?.[0].textObject).toEqual(page.textObject);
  expect(update).not.toHaveBeenCalled();
});

test("a system tap can omit the zero event type on either temple", async () => {
  for (const eventSource of [1, 3]) {
    const { emit, update } = await setup();
    const event = evenHubEventFromJson({ type: "sysEvent", jsonData: { eventSource } });
    expect(event.sysEvent).toBeDefined();
    expect(event.sysEvent?.eventType).toBeUndefined();
    emit(event);
    expect(update).toHaveBeenCalledOnce();
  }
});

test("single captured text region, whole replacements from long to short and back", async () => {
  const { create, emit, update, report } = await setup();
  const page = create.mock.calls[0][0].toJson();
  expect(page.textObject).toMatchObject([
    { containerID: 1, content: samples[0], isEventCapture: 1 },
  ]);
  for (const index of [1, 2, 0]) {
    emit(tap);
    await vi.waitFor(() =>
      expect(report).toHaveBeenLastCalledWith(expect.any(String), samples[index]),
    );
    expect(update.mock.lastCall?.[0].toJson()).toMatchObject({
      containerID: 1,
      content: samples[index],
    });
  }
});

test("ignores unrelated events and overlapping taps, retries the same failed sample", async () => {
  const { emit, update, report } = await setup();
  emit({});
  emit({ textEvent: new Text_ItemEvent({ containerID: 1, eventType: Event.SCROLL_TOP_EVENT }) });
  emit({ sysEvent: new Sys_ItemEvent({ eventType: Event.IMU_DATA_REPORT }) });
  emit({ sysEvent: new Sys_ItemEvent({ eventType: Event.FOREGROUND_ENTER_EVENT }) });
  expect(update).not.toHaveBeenCalled();
  update.mockRejectedValueOnce(new Error("disconnected"));
  emit(tap);
  emit(tap);
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(expect.stringContaining("retry")));
  expect(update).toHaveBeenCalledTimes(1);
  emit({ textEvent: new Text_ItemEvent({ eventType: Event.CLICK_EVENT }) });
  expect(update.mock.lastCall?.[0].content).toBe(samples[1]);
});

test("double tap exits once and unsubscribes, including during an update", async () => {
  const { emit, exit, unsubscribe, report } = await setup();
  emit(tap);
  emit(doubleTap);
  emit(doubleTap);
  await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
  expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  expect(report).toHaveBeenCalledOnce();
});

test("no gesture handler if the SDK rejected startup", async () => {
  const { emit, report } = await setup(StartUpPageCreateResult.invalid);
  expect(emit).toBeUndefined();
  expect(report).toHaveBeenCalledWith(expect.stringContaining("rejected"));
});
