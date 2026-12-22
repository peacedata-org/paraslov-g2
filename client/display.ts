import {
  CreateStartUpPageContainer,
  RebuildPageContainer,
  ListContainerProperty,
  ListItemContainerProperty,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  type EvenAppBridge,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
} from "@evenrealities/even_hub_sdk";
import { SLOT_COUNT, TEXT_WIDTH } from "../src/lab/liveConversation";
import { latest } from "../src/lab/latest";
import { badgeImage, badges, ROW_HEIGHT, TILE_ROWS } from "./speakers";

import type { Brightness } from "../src/lab/preferences";

type Frame = { content: string; textColor: Brightness; frame?: boolean; marker?: boolean };
const RETRY_MIN = 500;
const RETRY_MAX = 8000;
const target = (i: number) => ({ containerID: i + 1, containerName: `line${i + 1}` });
const border = {
  xPosition: 12,
  yPosition: 4,
  width: 552,
  height: 280,
  borderWidth: 1,
  borderColor: 1,
};
function standbyPage(frame: Frame) {
  return {
    containerTotalNum: 1,
    textObject: [
      new TextContainerProperty({
        ...target(0),
        ...border,
        paddingLength: 4,
        isEventCapture: 1,
        borderWidth: frame.frame === false ? 0 : 1,
        content: frame.content,
        textColor: frame.textColor,
      }),
    ],
  };
}
function conversationPage(text: Frame[], framed: boolean) {
  return {
    containerTotalNum: SLOT_COUNT + 1 + badges.length,
    listObject: [
      new ListContainerProperty({
        containerID: SLOT_COUNT + 1,
        containerName: "frame",
        ...border,
        borderWidth: framed ? 1 : 0,
        isEventCapture: 0,
        itemContainer: new ListItemContainerProperty({ itemCount: 1, itemName: [" "] }),
      }),
    ],
    imageObject: badges,
    textObject: text.map(
      (line, i) =>
        new TextContainerProperty({
          ...target(i),
          ...line,
          xPosition: 560 - TEXT_WIDTH,
          yPosition: 8 + i * ROW_HEIGHT,
          width: TEXT_WIDTH,
          height: ROW_HEIGHT - 1,
          paddingLength: 0,
          isEventCapture: i === 0 ? 1 : 0,
        }),
    ),
  };
}

export async function createDisplay(
  bridge: Pick<
    EvenAppBridge,
    | "createStartUpPageContainer"
    | "rebuildPageContainer"
    | "textContainerUpgrade"
    | "updateImageRawData"
  >,
  initial: string,
  onError: () => void,
) {
  let last: Frame = { content: initial, textColor: 4 };
  // undefined: the SDK did not confirm this line, so its content is unknown.
  let sent: (Frame | undefined)[] = [last];
  const created = await bridge.createStartUpPageContainer(
    new CreateStartUpPageContainer(standbyPage(last)),
  );
  if (created !== StartUpPageCreateResult.success) throw new Error("G2 page rejected");
  let tileKeys: string[] = [];
  let framed = true;
  let cursor = 0;
  let revision = 0;
  // A new page is due when wantedPage moves past builtPage.
  let wantedPage = 0;
  let builtPage = 0;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = RETRY_MIN;
  async function deliver(frame: Frame, version: number) {
    const conversation = frame.content.includes("\t");
    const labels: string[] = [];
    const lines = conversation
      ? frame.content.split("\n").map((line) => {
          const [tag, body] = line.split("\t");
          labels.push(tag);
          return { content: body || " ", textColor: frame.textColor };
        })
      : [frame];
    // Change the page only on entry/exit. Every caption, including a wrapped
    // continuation, has a fixed physical x coordinate for the entire call.
    const nextFrame = frame.frame !== false;
    const epoch = wantedPage;
    if (epoch !== builtPage || lines.length !== sent.length || nextFrame !== framed) {
      const page = conversation ? conversationPage(lines, nextFrame) : standbyPage(frame);
      builtPage = -1;
      if (!(await bridge.rebuildPageContainer(new RebuildPageContainer(page))))
        throw new Error("G2 page rejected");
      builtPage = epoch;
      sent = [...lines];
      framed = nextFrame;
      tileKeys = [];
    }
    // A snapshot can span the wrap. Paint from the previous cursor so a
    // batch following slot 7 reaches the SDK as 8, 1, 2 rather than 1, 2, 8.
    let failed = false;
    for (let step = 0; step < lines.length; step++) {
      // The newer frame covers every line; do not keep painting a stale one.
      if (version !== revision) break;
      const i = (cursor + step) % lines.length;
      const line = lines[i];
      const shown = sent[i];
      if (
        shown?.content === line.content &&
        (line.content === " " || shown.textColor === line.textColor)
      )
        continue;
      const update = new TextContainerUpgrade({
        ...target(i),
        content: line.content,
        textColor: line.textColor,
      });
      // One rejected line must not hold back the others.
      if (await bridge.textContainerUpgrade(update).catch(() => false)) sent[i] = line;
      else {
        sent[i] = undefined;
        failed = true;
      }
    }
    // A superseded frame still reports its rejected lines to the error counter.
    if (version !== revision) {
      if (failed) throw new Error("G2 update failed");
      return;
    }
    cursor = Math.max(
      0,
      labels.findIndex((label) => label.startsWith("› ")),
    );
    for (const [i, tile] of conversation ? badges.entries() : []) {
      if (version !== revision) break;
      const group = labels
        .slice(i * TILE_ROWS, (i + 1) * TILE_ROWS)
        .map((label) => (frame.marker === false ? label.replace(/^› /u, "  ") : label));
      const key = frame.textColor + group.join("\n");
      if (tileKeys[i] === key) continue;
      const result = await bridge
        .updateImageRawData(
          new ImageRawDataUpdate({
            containerID: tile.containerID,
            containerName: tile.containerName,
            imageData: badgeImage(group, frame.textColor),
          }),
        )
        .catch(() => undefined);
      if (result === ImageRawDataUpdateResult.success) tileKeys[i] = key;
      else {
        tileKeys[i] = "";
        failed = true;
      }
    }
    if (failed) throw new Error("G2 update failed");
  }
  const output = latest<Frame>(async (frame) => {
    const version = revision;
    try {
      await deliver(frame, version);
      delay = RETRY_MIN;
    } catch (error) {
      // The last words of a phrase have no later frame to repair them.
      if (!stopped && version === revision) {
        retry = setTimeout(() => output.post(frame), delay);
        delay = Math.min(delay * 2, RETRY_MAX);
      }
      throw error;
    }
  }, onError);
  function post(frame: Frame) {
    revision++;
    clearTimeout(retry);
    last = frame;
    output.post(frame);
  }
  return {
    post,
    /** After the glasses return, what they show is unknown: rebuild and repaint. */
    refresh() {
      if (stopped) return;
      wantedPage++;
      post(last);
    },
    idle: () => output.idle(),
    stop() {
      stopped = true;
      revision++;
      clearTimeout(retry);
      output.stop();
    },
  };
}
