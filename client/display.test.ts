import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  ImageRawDataUpdateResult,
  StartUpPageCreateResult,
  type RebuildPageContainer,
  type TextContainerUpgrade,
} from "@evenrealities/even_hub_sdk";
import { LiveConversation } from "../src/lab/liveConversation";
import { createDisplay } from "./display";
import { defaults } from "../src/lab/preferences";

vi.mock("./speakers", async (original) => ({
  ...(await original<typeof import("./speakers")>()),
  badgeImage: () => new Uint8Array(1),
}));

afterEach(() => vi.useRealTimers());

test("one batched snapshot crossing the wrap writes 8 → 1 → 2; relabels never resend text", async () => {
  const writes: number[] = [];
  const onError = vi.fn();
  const bridge = {
    createStartUpPageContainer: async () => StartUpPageCreateResult.success,
    rebuildPageContainer: vi.fn(async () => true),
    textContainerUpgrade: async (change: TextContainerUpgrade) => {
      writes.push(change.containerID!);
      return true;
    },
    updateImageRawData: vi.fn(async () => ImageRawDataUpdateResult.success),
  };
  const display = await createDisplay(bridge, "Слушаю", onError);
  const live = new LiveConversation();
  const rows = Array.from({ length: 10 }, (_, i) => ({
    text: `Слово ${i + 1}`,
    turnId: `t${i + 1}`,
    speakerName: "Я",
    isFinal: true,
    overlap: false,
    uncertain: false,
    speakerChange: false,
  }));
  display.post({ content: live.update(rows.slice(0, 7)), textColor: 4 });
  await display.idle();
  display.post({ content: live.update(rows), textColor: 4 });
  await display.idle();
  expect(writes).toEqual([8, 1, 2]);
  bridge.updateImageRawData.mockClear();
  rows[8] = { ...rows[8], speakerName: "Друг" };
  display.post({ content: live.update(rows), textColor: 4 });
  await display.idle();
  expect(writes).toEqual([8, 1, 2]);
  expect(bridge.updateImageRawData).toHaveBeenCalledOnce();
  expect(bridge.rebuildPageContainer).toHaveBeenCalledOnce();
  expect(onError).not.toHaveBeenCalled();
  display.stop();
});

// A fake SDK that records what the glasses would actually hold.
function fakeGlasses() {
  const lines = new Map<number, string>();
  const bridge = {
    createStartUpPageContainer: async () => StartUpPageCreateResult.success,
    rebuildPageContainer: vi.fn(async (page: RebuildPageContainer) => {
      lines.clear();
      for (const text of page.textObject!) lines.set(text.containerID!, text.content!);
      return true;
    }),
    textContainerUpgrade: vi.fn(async (change: TextContainerUpgrade) => {
      lines.set(change.containerID!, change.content!);
      return true;
    }),
    updateImageRawData: vi.fn(async () => ImageRawDataUpdateResult.success),
  };
  return { bridge, lines };
}
const conversation = (...words: string[]) =>
  Array.from({ length: 8 }, (_, i) => `  Я:\t${words[i] ?? ""}`).join("\n");

test("a rejected or thrown line keeps the others and the final text is retried", async () => {
  vi.useFakeTimers();
  const { bridge, lines } = fakeGlasses();
  const onError = vi.fn();
  const display = await createDisplay(bridge, "Слушаю", onError);
  display.post({ content: conversation("раз"), textColor: 4 });
  await display.idle();
  bridge.textContainerUpgrade.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("link"));
  display.post({ content: conversation("один", "два", "три"), textColor: 4 });
  await display.idle();
  expect([lines.get(1), lines.get(2), lines.get(3)]).toEqual(["раз", " ", "три"]);
  expect(onError).toHaveBeenCalledOnce();
  bridge.textContainerUpgrade.mockClear();
  await vi.advanceTimersByTimeAsync(500);
  expect([lines.get(1), lines.get(2), lines.get(3)]).toEqual(["один", "два", "три"]);
  expect(bridge.textContainerUpgrade).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(bridge.textContainerUpgrade).toHaveBeenCalledTimes(2);
  display.stop();
});

test("a failed page or badge is retried with backoff until stop", async () => {
  vi.useFakeTimers();
  const { bridge, lines } = fakeGlasses();
  const display = await createDisplay(bridge, "Слушаю", vi.fn());
  bridge.rebuildPageContainer.mockResolvedValueOnce(false);
  display.post({ content: conversation("раз"), textColor: 4 });
  await display.idle();
  bridge.updateImageRawData.mockResolvedValueOnce(ImageRawDataUpdateResult.sendFailed);
  await vi.advanceTimersByTimeAsync(500);
  expect(lines.get(1)).toBe("раз");
  expect(bridge.updateImageRawData).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1000);
  expect(bridge.updateImageRawData).toHaveBeenCalledTimes(3);
  bridge.textContainerUpgrade.mockResolvedValue(false);
  display.post({ content: conversation("два"), textColor: 4 });
  await display.idle();
  await vi.advanceTimersByTimeAsync(1500);
  expect(bridge.textContainerUpgrade).toHaveBeenCalledTimes(3);
  display.stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(bridge.textContainerUpgrade).toHaveBeenCalledTimes(3);
});

test("a clear overtakes a slow frame and nothing stale is written or retried later", async () => {
  vi.useFakeTimers();
  const { bridge, lines } = fakeGlasses();
  const onError = vi.fn();
  const display = await createDisplay(bridge, "Слушаю", onError);
  display.post({ content: conversation("раз"), textColor: 4 });
  await display.idle();
  let release!: (ok: boolean) => void;
  bridge.textContainerUpgrade.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        release = resolve;
      }),
  );
  display.post({ content: conversation("один", "два", "три"), textColor: 4 });
  display.post({ content: " ", textColor: 4 });
  release(false);
  await display.idle();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(bridge.textContainerUpgrade).toHaveBeenCalledOnce();
  expect([...lines.values()]).toEqual([" "]);
  // The rejection counts even though the frame was already superseded.
  expect(onError).toHaveBeenCalledOnce();
  display.stop();
});

test("a rejected line still counts when a newer frame arrives during the badges", async () => {
  const { bridge } = fakeGlasses();
  const onError = vi.fn();
  const display = await createDisplay(bridge, "Слушаю", onError);
  display.post({ content: conversation(), textColor: 4 });
  await display.idle();
  bridge.textContainerUpgrade.mockResolvedValueOnce(false);
  bridge.updateImageRawData.mockImplementationOnce(async () => {
    display.post({ content: " ", textColor: 4 });
    return ImageRawDataUpdateResult.success;
  });
  display.post({ content: conversation("раз").replaceAll("Я:", "Друг:"), textColor: 4 });
  await display.idle();
  expect(onError).toHaveBeenCalledOnce();
  display.stop();
});

test("a superseded frame stops sending its speaker tiles", async () => {
  const { bridge } = fakeGlasses();
  const display = await createDisplay(bridge, "Слушаю", vi.fn());
  bridge.updateImageRawData.mockImplementationOnce(async () => {
    display.post({ content: " ", textColor: 4 });
    return ImageRawDataUpdateResult.success;
  });
  display.post({ content: conversation("раз"), textColor: 4 });
  await display.idle();
  expect(bridge.updateImageRawData).toHaveBeenCalledOnce();
  display.stop();
});

test("refresh after the glasses return rebuilds the latest screen only", async () => {
  const { bridge, lines } = fakeGlasses();
  const display = await createDisplay(bridge, "Слушаю", vi.fn());
  display.post({ content: conversation("раз", "два"), textColor: 4 });
  await display.idle();
  lines.clear();
  bridge.updateImageRawData.mockClear();
  display.refresh();
  await display.idle();
  expect([lines.get(1), lines.get(2)]).toEqual(["раз", "два"]);
  expect(bridge.rebuildPageContainer).toHaveBeenCalledTimes(2);
  expect(bridge.updateImageRawData).toHaveBeenCalledTimes(2);
  display.stop();
  display.refresh();
  expect(bridge.rebuildPageContainer).toHaveBeenCalledTimes(2);
});

test("compact mode is a bottom block of three rows; eight rows keep their geometry", async () => {
  const pages: RebuildPageContainer[] = [];
  const images: number[] = [];
  const onError = vi.fn();
  const display = await createDisplay(
    {
      createStartUpPageContainer: async () => StartUpPageCreateResult.success,
      rebuildPageContainer: async (page: RebuildPageContainer) => {
        pages.push(page);
        return true;
      },
      textContainerUpgrade: async () => true,
      updateImageRawData: async (image) => {
        images.push(image.containerID!);
        return ImageRawDataUpdateResult.success;
      },
    },
    "Слушаю",
    onError,
  );
  const row = {
    text: "Да",
    speakerName: "Я",
    isFinal: true,
    overlap: false,
    uncertain: false,
    speakerChange: false,
  };
  const live = new LiveConversation();
  const show = async (layout: "full" | "compact") => {
    display.post({ content: live.update([row], { ...defaults, layout }), textColor: 4 });
    await display.idle();
    const page = pages.at(-1)!;
    const frame = page.listObject![0];
    return {
      total: page.containerTotalNum,
      frame: [frame.yPosition, frame.height],
      text: page.textObject!.map((line) => line.yPosition),
      tiles: page.imageObject!.map((tile) => [tile.yPosition, tile.height]),
      capture: page.textObject!.filter((line) => line.isEventCapture).length,
    };
  };
  expect(await show("full")).toEqual({
    total: 11,
    frame: [4, 280],
    text: [8, 42, 76, 110, 144, 178, 212, 246],
    tiles: [
      [8, 136],
      [144, 136],
    ],
    capture: 1,
  });
  expect(images).toEqual([10, 11]);
  images.length = 0;
  expect(await show("compact")).toEqual({
    total: 5,
    frame: [174, 110],
    text: [178, 212, 246],
    tiles: [[178, 102]],
    capture: 1,
  });
  expect(images).toEqual([10]);
  expect((await show("full")).total).toBe(11);
  expect(pages).toHaveLength(3);
  expect(onError).not.toHaveBeenCalled();
  display.stop();
});
