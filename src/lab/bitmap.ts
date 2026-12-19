import {
  type EvenAppBridge,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  RebuildPageContainer,
  TextContainerProperty,
} from "@evenrealities/even_hub_sdk";

// Four tiles fit the SDK's 288 × 144 image limit. The unused right margin
// holds the required gesture target without covering any image pixels.
const width = 256;
const height = 144;
const tiles = Array.from(
  { length: 4 },
  (_, i) =>
    new ImageContainerProperty({
      containerID: i + 2,
      containerName: `tile${i}`,
      xPosition: 16 + (i % 2) * width,
      yPosition: Math.floor(i / 2) * height,
      width,
      height,
    }),
);

export const FRAMES = ["solid", "dotted", "dashed", "double"] as const;
export type Frame = (typeof FRAMES)[number];
export const FRAME_NAMES: Record<Frame, string> = {
  solid: "сплошная",
  double: "двойная",
  dashed: "пунктир",
  dotted: "точки",
};

// Frames are drawn inside the canvas so every tile seam stays aligned.
export function drawFrame(ctx: CanvasRenderingContext2D, w: number, h: number, frame: Frame) {
  ctx.save();
  ctx.fillStyle = "white";
  const box = (inset: number, on: number, period: number) => {
    for (let x = inset; x < w - inset; x++)
      if ((x - inset) % period < on) {
        ctx.fillRect(x, inset, 1, 1);
        ctx.fillRect(x, h - inset - 1, 1, 1);
      }
    for (let y = inset; y < h - inset; y++)
      if ((y - inset) % period < on) {
        ctx.fillRect(inset, y, 1, 1);
        ctx.fillRect(w - inset - 1, y, 1, 1);
      }
  };
  box(
    0,
    frame === "dotted" ? 2 : frame === "dashed" ? 10 : 1,
    frame === "dotted" ? 7 : frame === "dashed" ? 16 : 1,
  );
  if (frame === "double") box(3, 1, 1);
  ctx.restore();
}

export function rasterize(
  content: string | ((measure: (text: string) => number, width: number) => string),
  fontSize: number,
  border: boolean | Frame = false,
) {
  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = height * 2;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = "black";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "white";
  if (border) drawFrame(ctx, canvas.width, canvas.height, border === true ? "solid" : border);
  ctx.font = `500 ${fontSize}px sans-serif`;
  const inset = border ? 9 : 0;
  const rows = (
    typeof content === "function"
      ? content((text) => ctx.measureText(text).width, canvas.width - 2 * inset)
      : content
  ).split("\n");
  const step = canvas.height / rows.length;
  const metrics = ctx.measureText("ЁйЩру");
  const offset = (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
  rows.forEach((text, i) => {
    ctx.fillText(text, inset, Math.round((i + 0.5) * step + offset));
  });

  // Render the complete lines first so that glyphs straddling a seam line up.
  const tile = document.createElement("canvas");
  tile.width = width;
  tile.height = height;
  const dest = tile.getContext("2d")!;
  return tiles.map((_, i) => {
    dest.drawImage(canvas, -(i % 2) * width, -Math.floor(i / 2) * height);
    const png = tile.toDataURL("image/png").split(",")[1];
    return Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
  });
}

export async function showBitmap(
  bridge: Pick<EvenAppBridge, "rebuildPageContainer" | "updateImageRawData">,
  images: Uint8Array[],
  reuse: boolean,
  isClosing: () => boolean,
  previous?: Uint8Array[],
) {
  if (!reuse) {
    const ready = await bridge.rebuildPageContainer(
      new RebuildPageContainer({
        containerTotalNum: 5,
        textObject: [
          new TextContainerProperty({
            containerID: 1,
            containerName: "tap",
            isEventCapture: 1,
            xPosition: 528,
            yPosition: 0,
            width: 48,
            height: 48,
            content: " ",
          }),
        ],
        imageObject: tiles,
      }),
    );
    if (!ready) return false;
  }
  for (const [i, tile] of tiles.entries()) {
    if (isClosing()) return false;
    const old = previous?.[i];
    if (reuse && old && old.length === images[i].length && old.every((v, j) => v === images[i][j]))
      continue;
    const result = await bridge.updateImageRawData(
      new ImageRawDataUpdate({
        containerID: tile.containerID,
        containerName: tile.containerName,
        imageData: images[i],
      }),
    );
    if (result !== ImageRawDataUpdateResult.success) return false;
  }
  return true;
}
