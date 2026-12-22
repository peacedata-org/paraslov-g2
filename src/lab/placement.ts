// Where caption rows sit on the 576×288 G2 screen. What they say is decided by
// LiveConversation; the glasses and the phone preview both place it from here.
import { SLOT_COUNT, SPEAKER_WIDTH, TEXT_WIDTH } from "./liveConversation";

export const SCREEN = { width: 576, height: 288 };
export const ROW_HEIGHT = 34;
export const SPEAKER_X = 16;
export const TEXT_X = 560 - TEXT_WIDTH;
export const ROW_WIDTH = TEXT_X + TEXT_WIDTH - SPEAKER_X;
// An SDK image container is at most 144 px high.
const TILE_ROWS = Math.floor(144 / ROW_HEIGHT);

/** A block is anchored to the bottom edge, so a shorter one leaves the view above it clear. */
export function placement(rows: number) {
  const top = 8 + (SLOT_COUNT - rows) * ROW_HEIGHT;
  return {
    rowY: (row: number) => top + row * ROW_HEIGHT,
    border: { x: 12, y: top - 4, width: 552, height: rows * ROW_HEIGHT + 8 },
    badgeTiles: Array.from({ length: Math.ceil(rows / TILE_ROWS) }, (_, i) => ({
      first: i * TILE_ROWS,
      rows: Math.min(TILE_ROWS, rows - i * TILE_ROWS),
      x: SPEAKER_X,
      width: SPEAKER_WIDTH,
    })),
  };
}

/** A rendered conversation: one `marker speaker<TAB>speech` line per physical row. */
export function screenRows(content: string) {
  return content.split("\n").map((line) => {
    const [label, text = ""] = line.split("\t");
    return { label, text };
  });
}

export function badge(label: string) {
  const tag = label.slice(2).replace(/:$/u, "");
  return {
    face: tag.replace(/^<< | >>$/gu, ""),
    side: tag.startsWith("<< ") ? "<<" : tag.endsWith(" >>") ? ">>" : "",
    active: label.startsWith("› "),
  };
}

/** Width of the line after a badge: 0 is none, 1 is plain, 3 marks the active row. */
export function divider(label: string, marker = true) {
  const { face, side, active } = badge(label);
  if (marker && active) return 3;
  return face || side ? 1 : 0;
}
