import { expect, test, vi } from "vite-plus/test";
import {
  ImageRawDataUpdateResult,
  StartUpPageCreateResult,
  type TextContainerUpgrade,
} from "@evenrealities/even_hub_sdk";
import { LiveConversation } from "../src/lab/liveConversation";
import { createDisplay } from "./display";

vi.mock("./speakers", async (original) => ({
  ...(await original<typeof import("./speakers")>()),
  badgeImage: () => new Uint8Array(1),
}));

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
