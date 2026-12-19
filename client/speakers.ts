import type { Brightness } from "../src/lab/preferences";
import { ImageContainerProperty } from "@evenrealities/even_hub_sdk";
import { SLOT_COUNT, SPEAKER_WIDTH } from "../src/lab/liveConversation";

// Only the badges are images. The eight speech lines stay native SDK text.
// Two small tiles fit the 144 px image height limit and update independently.
export const ROW_HEIGHT = 34;
export const TILE_ROWS = SLOT_COUNT / 2;
export const badges = [0, 1].map(
  (i) =>
    new ImageContainerProperty({
      containerID: SLOT_COUNT + 2 + i,
      containerName: `badges${i}`,
      xPosition: 16,
      yPosition: 8 + i * TILE_ROWS * ROW_HEIGHT,
      width: SPEAKER_WIDTH,
      height: TILE_ROWS * ROW_HEIGHT,
    }),
);

export function badgeImage(labels: string[], brightness: Brightness) {
  const canvas = document.createElement("canvas");
  canvas.width = SPEAKER_WIDTH;
  canvas.height = TILE_ROWS * ROW_HEIGHT;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "black";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = ["#555", "#888", "#bbb", "#fff"][brightness - 1];
  labels.forEach((label, index) => {
    const y = index * ROW_HEIGHT + 16;
    if (!label) return;
    const tag = label.slice(2).replace(/:$/u, "");
    const active = label.startsWith("› ");
    // Face and direction share a column. The separator marks the active row.
    if (tag) {
      const side = tag.startsWith("<< ") ? "<<" : tag.endsWith(" >>") ? ">>" : "";
      ctx.font = tag === "Я" ? "bold 19px sans-serif" : "17px monospace";
      ctx.fillText(tag.replace(/^<< | >>$/gu, ""), 27, y, 51);
      ctx.font = "bold 16px monospace";
      ctx.fillText(side, 71, y);
    }
    if (tag || active) ctx.fillRect(85, y - 9, active ? 3 : 1, 19);
  });
  const png = canvas.toDataURL("image/png").split(",")[1];
  return Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
}
