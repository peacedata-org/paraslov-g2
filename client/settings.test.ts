import { expect, test } from "vite-plus/test";
import { sampleLines } from "./settings";
import { defaults, preferences, brightnessAt } from "../src/lab/preferences";

test("only validated display options survive a storage roundtrip", () => {
  const value = preferences({
    ...defaults,
    brightness: 3,
    dim: 5,
    clear: 60,
    tap: "pause",
    self: false,
  });
  expect(preferences(JSON.parse(JSON.stringify(value)))).toEqual(value);
  expect(
    preferences({
      brightness: 0,
      dim: -1,
      clear: "never",
      self: "false",
      tap: "exit",
      text: "discard",
    }),
  ).toEqual(defaults);
});

test("brightness never increases on silence and respects disabled dimming", () => {
  expect(brightnessAt(defaults, 11999)).toBe(4);
  expect(brightnessAt(defaults, 12000)).toBe(2);
  expect(brightnessAt({ ...defaults, dim: 0 }, 1200000)).toBe(4);
  expect(brightnessAt({ ...defaults, brightness: 1 }, 1200000)).toBe(1);
  expect(brightnessAt({ ...defaults, brightness: 2, dim: 5 }, 5000)).toBe(1);
});

test("changing speaker style and direction preserves every sample text and slot", () => {
  const lines = sampleLines(defaults);
  const numbered = sampleLines({ ...defaults, speakers: "numbers", direction: false });
  const body = (line: string) => line.split("\t")[1];
  expect(numbered.map(body)).toEqual(lines.map(body));
  expect(numbered.map((line) => line.slice(2).split(":")[0])).toEqual(["№1", "Я", "№2", "№1"]);
  const hidden = sampleLines({ ...defaults, speakers: "hidden", self: false, direction: false });
  expect(hidden).toHaveLength(3);
  expect(hidden.every((line) => line.slice(2).startsWith(":\t"))).toBe(true);
});
