import type { Brightness } from "../src/lab/preferences";
import { ImageContainerProperty } from "@evenrealities/even_hub_sdk";
import { SLOT_COUNT, SPEAKER_WIDTH } from "../src/lab/liveConversation";
import { badge, divider, placement, ROW_HEIGHT } from "../src/lab/placement";

// Only the badges are images. The speech lines stay native SDK text.
// Small tiles fit the 144 px image height limit and update independently.
export function badgeTiles(rows: number) {
  const { rowY, badgeTiles } = placement(rows);
  return badgeTiles.map((tile, i) => ({
    ...tile,
    container: new ImageContainerProperty({
      containerID: SLOT_COUNT + 2 + i,
      containerName: `badges${i}`,
      xPosition: tile.x,
      yPosition: rowY(tile.first),
      width: tile.width,
      height: tile.rows * ROW_HEIGHT,
    }),
  }));
}

export function badgeImage(labels: string[], brightness: Brightness) {
  const canvas = document.createElement("canvas");
  canvas.width = SPEAKER_WIDTH;
  canvas.height = labels.length * ROW_HEIGHT;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "black";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = ["#555", "#888", "#bbb", "#fff"][brightness - 1];
  labels.forEach((label, index) => {
    const y = index * ROW_HEIGHT + 16;
    if (!label) return;
    const { face, side } = badge(label);
    // Face and direction share a column. The separator marks the active row.
    if (face || side) {
      ctx.font = face === "Я" ? "bold 19px sans-serif" : "17px monospace";
      ctx.fillText(face, 27, y, 51);
      ctx.font = "bold 16px monospace";
      ctx.fillText(side, 71, y);
    }
    // The display has already removed the marker from the label when it is off.
    const width = divider(label);
    if (width) ctx.fillRect(85, y - 9, width, 19);
  });
  const png = canvas.toDataURL("image/png").split(",")[1];
  return Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
}
