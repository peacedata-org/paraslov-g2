import { expect, test } from "vite-plus/test";
import { EMOTICONS, nativeMeasure } from "./captions";
import { SUPPORTED_GLYPHS } from "./glyphs";

test("speaker faces use measured glyphs, fit and are visually distinct", () => {
  expect(EMOTICONS.length).toBeGreaterThanOrEqual(100);
  const normalized = new Set<string>();
  for (const face of EMOTICONS) {
    expect(nativeMeasure(face), face).toBeLessThanOrEqual(8);
    for (const char of face)
      expect(SUPPORTED_GLYPHS.has(char.codePointAt(0)!), `${face}: ${char}`).toBe(true);
    // Treat near-identical marks as interchangeable at G2 size.
    const visual = face
      .replace(/[_＿‿﹏]/gu, "_")
      .replace(/0/g, "O")
      .replace(/X/g, "x")
      .replace(/★/g, "☆")
      .replace(/♥/g, "♡");
    expect(normalized.has(visual), face).toBe(false);
    normalized.add(visual);
  }
  expect(normalized.has("(?_?)")).toBe(false);
});
