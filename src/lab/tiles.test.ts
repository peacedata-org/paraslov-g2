import { describe, expect, it } from "vite-plus/test";
import { SUPPORTED_GLYPHS } from "./glyphs";
import { tileContent, tilePage, tilePageIndex, tileUpdates, type TileSnapshot } from "./tiles";

const items = Array.from({ length: 8 }, (_, i) => [`test${i}`, `Тест ${i}`] as const);
const snapshot = (selected: number, heartbeat = "ok"): TileSnapshot => ({
  items,
  selected,
  heartbeat,
  group: "main",
});

describe("tile menu", () => {
  it("pages arbitrary items and captures events exactly once", () => {
    expect(tilePageIndex(6)).toBe(1);
    const page = tilePage(snapshot(6));
    expect(page.containerTotalNum).toBe(3);
    expect(page.textObject.filter((tile) => tile.isEventCapture === 1)).toHaveLength(1);
    expect(page.textObject[0].content).toContain("Тест 6");
    expect(page.textObject[2].content).toContain("2/2");
  });
  it("only updates affected tiles and heartbeat", () => {
    expect(tileUpdates(snapshot(0), snapshot(1))).toHaveLength(2);
    expect(tileUpdates(snapshot(1), snapshot(1, "lost"))).toHaveLength(1);
    expect(tileUpdates(snapshot(1), snapshot(1))).toHaveLength(0);
  });
  it("uses supported selection and fallback glyphs", () => {
    for (const c of tileContent(items[0], true).replace(/\n/g, ""))
      expect(SUPPORTED_GLYPHS.has(c.codePointAt(0)!)).toBe(true);
  });
});
