import {
  CreateStartUpPageContainer,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  OsEventTypeList as Event,
  StartUpPageCreateResult,
  TextContainerProperty,
  waitForEvenAppBridge,
  type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import type { Action, Game } from "./game";
import { LatestFrame } from "./output";
import { height, renderer, width } from "./render";

const image = { containerID: 2, containerName: "maze" };
const captureId = 1;

export function gesture({ textEvent, sysEvent }: EvenHubEvent) {
  // Some protobuf hosts omit the default enum value (click = 0).
  const type =
    sysEvent?.eventType ??
    textEvent?.eventType ??
    (sysEvent || textEvent?.containerID === captureId ? Event.CLICK_EVENT : undefined);
  switch (type) {
    case Event.SCROLL_TOP_EVENT:
      return "left";
    case Event.SCROLL_BOTTOM_EVENT:
      return "right";
    case Event.CLICK_EVENT:
      return "step";
    case Event.DOUBLE_CLICK_EVENT:
      return "exit";
    case Event.FOREGROUND_EXIT_EVENT:
      return "pause";
    case Event.FOREGROUND_ENTER_EVENT:
      return "resume";
    case Event.SYSTEM_EXIT_EVENT:
    case Event.ABNORMAL_EXIT_EVENT:
      return "stop";
  }
}

async function png(canvas: HTMLCanvasElement) {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("PNG failed");
  return Array.from(new Uint8Array(await blob.arrayBuffer()));
}

export async function connect(
  current: () => Game,
  play: (action: Action) => void,
  status: (message: string) => void,
  confirmed: () => void,
) {
  // Waiting for the injected bridge must never gate the ordinary browser game.
  const bridge = await waitForEvenAppBridge();
  status("G2 · creating page");
  const result = await bridge.createStartUpPageContainer(
    new CreateStartUpPageContainer({
      containerTotalNum: 2,
      imageObject: [
        new ImageContainerProperty({
          ...image,
          width,
          height,
          xPosition: 188,
          yPosition: 72,
        }),
      ],
      textObject: [
        new TextContainerProperty({
          containerID: captureId,
          containerName: "controls",
          isEventCapture: 1,
          xPosition: 58,
          yPosition: 190,
          width: 460,
          height: 80,
          content: "Тап: шаг   Свайп: поворот\nДвойной тап: выход",
        }),
      ],
    }),
  );
  if (result !== StartUpPageCreateResult.success) {
    status(`Browser · G2 rejected page (${result})`);
    return;
  }
  const canvas = document.createElement("canvas");
  const draw = renderer(canvas);
  let paused = false;
  let closed = false;
  const output = new LatestFrame(
    async () => {
      draw(current());
      const imageData = await png(canvas);
      if (closed || paused) return false;
      const result = await bridge.updateImageRawData(
        new ImageRawDataUpdate({ ...image, imageData }),
      );
      if (result !== ImageRawDataUpdateResult.success) throw new Error(String(result));
    },
    status,
    confirmed,
  );

  let unsubscribe: (() => void) | undefined;
  function stop() {
    closed = true;
    output.stop();
    unsubscribe?.();
    status("Browser · G2 closed");
  }
  unsubscribe = bridge.onEvenHubEvent((event) => {
    const action = gesture(event);
    if (action === "stop") stop();
    else if (action === "exit") {
      stop();
      void bridge
        .shutDownPageContainer(0)
        .then((ok) => {
          if (!ok) status("Browser · G2 exit failed");
        })
        .catch(() => status("Browser · G2 exit failed"));
    } else if (action === "pause" || action === "resume") {
      paused = action === "pause";
      output.pause(paused);
    } else if (action && !paused) play(action);
  });
  return output;
}
