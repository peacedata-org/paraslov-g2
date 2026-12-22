import { afterEach, expect, test, vi } from "vite-plus/test";
import { drawPreview, sampleLines, sampleScreen } from "./settings";
import { defaults, preferences, brightnessAt, type Preferences } from "../src/lab/preferences";

afterEach(() => vi.unstubAllGlobals());

/** The divider class of every preview row, drawn against a minimal document. */
function previewDividers(settings: Preferences) {
  type Node = { children: Node[]; classes: Set<string> };
  const element = () => {
    const children: Node[] = [];
    const classes = new Set<string>();
    return {
      children,
      classes,
      style: {},
      classList: {
        toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
      },
      append: (...nodes: Node[]) => children.push(...nodes),
      replaceChildren: (...nodes: Node[]) => children.splice(0, children.length, ...nodes),
    };
  };
  vi.stubGlobal("document", { createElement: element });
  const preview = element();
  drawPreview(preview as unknown as HTMLElement, settings);
  const [, ...rows] = preview.children;
  return rows.map((row) => [...(row.children[0]?.classes ?? [])].join(" "));
}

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

test("the layout is opt-in, stored, and the preview shows the glasses' block", () => {
  expect(defaults.layout).toBe("full");
  expect(preferences({ brightness: 3 }).layout).toBe("full");
  expect(preferences({ layout: "compact" }).layout).toBe("compact");
  expect(preferences({ layout: 3 }).layout).toBe("full");
  expect(sampleScreen(defaults).split("\n")).toHaveLength(8);
  const rows = sampleScreen({ ...defaults, layout: "compact" }).split("\n");
  expect(rows).toHaveLength(3);
  // The fourth reply takes the first row, as on the glasses.
  expect(rows[0]).toMatch(/Тогда зайдём за кофе/u);
});

test("the preview draws a divider only where the glasses do", () => {
  const bare = { ...defaults, speakers: "hidden" as const, self: false, direction: false };
  const none = ["", "", "", "", "", "", "", ""];
  expect(previewDividers({ ...bare, marker: false })).toEqual(none);
  // The marker alone still shows the active row.
  expect(previewDividers(bare)).toEqual(["", "", "used active", "", "", "", "", ""]);
  // A face or a direction keeps the thin divider without the marker.
  const thin = ["used", "used", "used"];
  expect(previewDividers({ ...defaults, marker: false })).toEqual([
    "used",
    ...thin,
    "",
    "",
    "",
    "",
  ]);
  expect(previewDividers({ ...bare, direction: true, marker: false })).toEqual([
    ...thin,
    "",
    "",
    "",
    "",
    "",
  ]);
});
