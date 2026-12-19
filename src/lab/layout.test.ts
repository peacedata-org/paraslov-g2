import { expect, test } from "vite-plus/test";
import {
  EMOTICONS,
  CaptionRing,
  NATIVE_COLS,
  layoutCaption,
  layoutConversation,
  nativeMeasure,
  type Caption,
} from "./captions";

const row: Caption = {
  speakerName: "Анна",
  text: "один два три четыре пять шесть семь восемь девять десять",
  isFinal: true,
  overlap: false,
  uncertain: false,
  speakerChange: false,
};
const layout = { width: 18, measure: (s: string) => s.length };
test("native rows fit calibrated width and body budget", () => {
  const native = { width: NATIVE_COLS, measure: nativeMeasure };
  for (const slots of [false, true]) {
    const result = layoutConversation([row, row, row], 2, slots, native, 8).split("\n");
    expect(result.length).toBeLessThanOrEqual(8);
    expect(result.every((line) => nativeMeasure(line) <= NATIVE_COLS)).toBe(true);
  }
});
test("measured wrapping never squeezes text, even long words", () => {
  const lines = layoutCaption({ ...row, text: "сверхдлинноесловобезпробелов один два" }, layout);
  expect(lines.every((s) => s.length <= layout.width)).toBe(true);
  expect(lines.join("").replace(/\s/g, "")).toContain("сверхдлинноесловобезпробелов");
});
test("ring fills sequentially, wraps one line at a time, and updates partials in place", () => {
  const ring = new CaptionRing({ width: 20, measure: nativeMeasure }, 3);
  const say = (text: string, turn: number) =>
    ring.update({ ...row, speaker: { kind: "self" }, text }, turn);
  say("one", 0);
  say("two", 1);
  say("three", 2);
  const before = ring.render().split("\n");
  expect(before.map((line) => line.slice(2))).toEqual(["Я: one", "Я: two", "Я: three"]);
  say("four", 3);
  const after = ring.render().split("\n");
  expect(after.map((line) => line.slice(2))).toEqual(["Я: four", "Я: two", "Я: three"]);
  say("four extended", 3);
  expect(ring.render().split("\n").slice(1)).toEqual(after.slice(1));
});
test("a growing partial overwrites only the next physical line and can retract", () => {
  const ring = new CaptionRing({ width: 14, measure: nativeMeasure }, 3);
  const say = (text: string, turn: number) =>
    ring.update({ ...row, speaker: { kind: "self" }, text }, turn);
  say("one", 0);
  say("two", 1);
  say("three", 2);
  say("four", 3);
  const before = ring.render().split("\n");
  say("four five six seven", 3);
  const grown = ring.render().split("\n");
  expect(grown[2]).toBe(before[2]);
  expect(grown[1]).toContain("seven");
  say("four", 3);
  expect(ring.render().split("\n")[1]).toBe("");
  expect(ring.render().split("\n")[2]).toBe(before[2]);
});
test("a turn longer than the screen keeps its newest lines in physical ring positions", () => {
  const ring = new CaptionRing({ width: 10, measure: nativeMeasure }, 3);
  const long = {
    ...row,
    speaker: { kind: "self" as const },
    text: "aa bb cc dd ee ff gg hh ii jj kk",
  };
  const lines = layoutCaption(long, { width: 8, measure: nativeMeasure });
  ring.update(long, 0);
  const physical = ring
    .render()
    .split("\n")
    .map((line) => line.slice(2));
  expect(lines.length).toBeGreaterThan(3);
  for (let i = lines.length - 3; i < lines.length; i++) expect(physical[i % 3]).toBe(lines[i]);
});
test("speaker icon protocol maps deterministically and reserves self and unknown", () => {
  const bitmap = { ...layout, width: 100, bitmap: true };
  const contact = { ...row, speaker: { kind: "voice" as const, icon: 29 } };
  expect(layoutCaption(contact, bitmap)[0]).toContain(EMOTICONS[29]);
  expect(layoutCaption(contact, bitmap)[0]).toBe(
    layoutCaption(contact, { ...bitmap, bitmap: false })[0],
  );
  expect(layoutCaption({ ...contact, speaker: { kind: "self" } }, bitmap)[0]).toContain("Я:");
  expect(layoutCaption({ ...contact, speaker: { kind: "unknown" } }, bitmap)[0]).toContain(
    "(?_?):",
  );
  expect(new Set(EMOTICONS).size).toBeGreaterThanOrEqual(100);
  expect(EMOTICONS.every((face) => !/\p{M}/u.test(face))).toBe(true);
  expect(nativeMeasure("猫a")).toBe(3);
});
