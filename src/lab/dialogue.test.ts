import { expect, test } from "vite-plus/test";
import { formatCaptions, formatSlots, wrapCaption } from "./captions";
import { dialogue, dialogueTurns, FRAME_MS, PAUSE_FRAMES, utterances } from "./dialogue";

test("word pacing and utterance pauses produce a minute of conversation", () => {
  expect(dialogue.length * FRAME_MS).toBeGreaterThanOrEqual(60_000);
  expect(1000 / FRAME_MS).toBe(2.5);
  expect(PAUSE_FRAMES * FRAME_MS).toBeGreaterThanOrEqual(1000);
  expect(new Set(utterances.map(([name]) => name)).size).toBe(3);
  expect(dialogue.flat().some((row) => row.uncertain)).toBe(true);
  expect(dialogue.flat().some((row) => row.overlap)).toBe(true);
  for (let i = 1; i < dialogue.length; i++) {
    if (dialogueTurns[i] !== dialogueTurns[i - 1]) {
      for (let p = 1; p <= PAUSE_FRAMES; p++) expect(dialogue[i - p]).toEqual(dialogue[i - 1]);
    }
  }
});

test("inline names wrap and scroll keeps the newest lines", () => {
  const row = {
    ...dialogue[0][0],
    speakerName: "Анна",
    direction: undefined,
    text: "раз два три четыре пять",
    isFinal: true,
  };
  expect(wrapCaption(row, 12)).toEqual(["Анна: раз", "два три", "четыре пять"]);
  expect(formatCaptions([row], 2, 12)).toBe("два три\nчетыре пять");
});

test("slots rotate oldest zone while retaining other text", () => {
  const rows = [0, 1, 2, 3].map((n) => ({
    ...dialogue[0][0],
    text: `реплика ${n}`,
    isFinal: true,
  }));
  const first = formatSlots(rows.slice(0, 3), 2).split("\n");
  const next = formatSlots(rows.slice(1, 4), 3).split("\n");
  expect(next[0]).toContain("реплика 3");
  expect(next[3]).toBe(first[3]);
  expect(next[6].replace("›", " ")).toBe(first[6].replace("›", " "));
  expect(next[0]).toContain("›");
});
