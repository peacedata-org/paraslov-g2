import { expect, test } from "vite-plus/test";
import { decodeSnapshot } from "./captions";
import { LiveConversation } from "./liveConversation";
import { defaults } from "./preferences";

const caption = (text: string, isFinal = true) => ({
  text,
  isFinal,
  speakerName: "Я",
  overlap: false,
  uncertain: false,
  speakerChange: false,
});

test("eight physical slots keep their positions past the rolling 20-turn Android window", () => {
  const live = new LiveConversation();
  const expected = Array<string>(8).fill("");
  const rows = [];
  for (let i = 0; i < 65; i++) {
    const row = caption(`Слово ${i}`);
    rows.push(row);
    if (i) expected[(i - 1) % 8] = `  Я:\tСлово ${i - 1}`;
    expected[i % 8] = `› Я:\t${row.text}`;
    const recent = rows.slice(-20);
    expect(live.update(recent)).toBe(expected.join("\n"));
    expect(live.update(recent)).toBe(expected.join("\n"));
  }
});

const turn = (n: number, text = "Слово " + n, final = true) => ({
  ...caption(text, final),
  turnId: "t" + n,
});
const history = (count: number) => Array.from({ length: count }, (_, i) => turn(i + 1));
const cursor = (screen: string[]) => screen.findIndex((line) => line.startsWith("› ")) + 1;

test("a partial oscillating across the wrap boundary spends its second slot only once", () => {
  const live = new LiveConversation();
  const base = history(8);
  const before = live.update(base).split("\n");
  const markers = [15, 16, 15, 16, 15, 16, 15].map((words, i) => {
    const row = turn(9, "да ".repeat(words).trim(), i === 6);
    const lines = live.update([...base, row]).split("\n");
    return cursor(lines);
  });
  expect(markers).toEqual([1, 2, 2, 2, 2, 2, 2]);
  const screen = live.update([...base, turn(9, "да"), turn(10)]).split("\n");
  expect(cursor(screen)).toBe(3);
  expect(screen.slice(3, 7)).toEqual(before.slice(3, 7));
  expect(screen[7]).toBe("  Я:\tСлово 8");
});

test("a replacement split reuses the partial's position at the Android window boundary", () => {
  const live = new LiveConversation();
  const base = history(24);
  for (let n = 1; n <= 24; n++) live.update(base.slice(Math.max(0, n - 20), n));
  const before = live.update([...base.slice(-19), turn(25, "раз два три", false)]).split("\n");
  const after = live
    .update([...base.slice(-17), turn(26, "раз"), turn(27, "два"), turn(28, "три")])
    .split("\n");
  expect(after.slice(0, 3)).toEqual(["  Я:\tраз", "  Я:\tдва", "› Я:\tтри"]);
  expect(after.slice(3)).toEqual(before.slice(3));
});

test.each([9, 10])(
  "split of a three-line partial reuses all three slots (first ID t%i)",
  (firstId) => {
    const live = new LiveConversation();
    const base = history(8);
    const before = live.update([...base, turn(9, "да ".repeat(35), false)]).split("\n");
    const after = live
      .update([...base, turn(firstId, "раз"), turn(11, "два"), turn(12, "три")])
      .split("\n");
    expect(cursor(before)).toBe(3);
    expect(after.slice(0, 3)).toEqual(["  Я:\tраз", "  Я:\tдва", "› Я:\tтри"]);
    expect(after.slice(3)).toEqual(before.slice(3));
  },
);

test("returning muted history cannot displace the live tail or steal its corrections", () => {
  const live = new LiveConversation();
  const base = history(12);
  const active = turn(13, "начало", false);
  const before = live.update([...base.map((row, i) => ({ ...row, muted: i < 3 })), active]);
  const after = live.update([...base, active]);
  expect(after).toEqual(before);
  expect(cursor(live.update([...base, turn(13, "да ".repeat(16))]).split("\n"))).toBe(3);
});

test("an old companion correcting several finals in place does not append them", () => {
  const live = new LiveConversation();
  const base = history(9).map((row) => caption(row.text));
  const before = live.update(base).split("\n");
  const after = live
    .update([...base.slice(0, 6), caption("семь"), caption("восемь"), caption("девять")])
    .split("\n");
  expect(after[0]).toBe("› Я:\tдевять");
  expect(after.slice(1, 6)).toEqual(before.slice(1, 6));
  expect(after.slice(6)).toEqual(["  Я:\tсемь", "  Я:\tвосемь"]);
});

test("partial revisions across 8→1 never backtrack, even after a shorter final", () => {
  const live = new LiveConversation();
  const history = Array.from({ length: 7 }, (_, i) => caption(`Слово ${i}`));
  const show = (text: string, final = false) =>
    live.update([...history, caption(text, final)]).split("\n");
  const short = show("Привет");
  expect(short[7]).toBe("› Я:\tПривет…");
  const longer = show("Привет " + "сегодня ".repeat(7));
  expect(longer[0]).toMatch(/^› /u);
  expect(longer.slice(1, 7)).toEqual(short.slice(1, 7));
  const final = show("Привет всем", true);
  expect(final[0]).toBe("› Я:\tПривет всем");
  expect(final[7]).toBe("");
  expect(final.slice(1, 7)).toEqual(short.slice(1, 7));
  expect(live.update([...history, caption("Привет всем"), caption("Ответ")]).split("\n")[1]).toBe(
    "› Я:\tОтвет",
  );
});

test("mute and retraction clear only their own slots; empty resets the cursor", () => {
  const live = new LiveConversation();
  const [a, b, c] = [caption("Один"), caption("Два"), caption("Три")];
  live.update([a, b, c]);
  expect(
    live
      .update([a, { ...b, muted: true }, c])
      .split("\n")
      .slice(0, 3),
  ).toEqual(["  Я:\tОдин", "", "› Я:\tТри"]);
  expect(
    live
      .update([c, caption("Четыре")])
      .split("\n")
      .slice(0, 4),
  ).toEqual(["", "", "  Я:\tТри", "› Я:\tЧетыре"]);
  expect(live.update([])).toBe("");
  expect(live.update([a]).split("\n")[0]).toBe("› Я:\tОдин");
});

test("stable turn IDs distinguish identical replies, late self/unknown changes never move the cursor", () => {
  const live = new LiveConversation();
  const voice = { ...caption("Да"), speakerName: "", speaker: { kind: "voice" as const, icon: 0 } };
  const show = (rows: object[]) => {
    const decoded = decodeSnapshot(JSON.stringify({ version: 1, captions: rows }));
    return live.update(decoded!).split("\n");
  };
  const a = { ...voice, turnId: "t2" };
  const b = { ...voice, turnId: "t1" };
  const c = { ...voice, turnId: "t3" };
  const start = show([a, b, c]);
  expect(start.slice(0, 3)).toEqual(["  (^_^):\tДа", "  (^_^):\tДа", "› (^_^):\tДа"]);
  const self = { ...b, speaker: { kind: "self" }, direction: 48 };
  const relabeled = show([a, self, { ...c, uncertain: true }]);
  expect(relabeled.slice(0, 3)).toEqual(["  (^_^):\tДа", "  Я:\tДа", "› (o_o):\tДа"]);
  const d = { ...voice, turnId: "t4", isFinal: false };
  const fourth = show([self, c, d]);
  expect(fourth.slice(0, 4)).toEqual(["", "  Я:\tДа", "  (^_^):\tДа", "› (^_^):\tДа…"]);
  const final = show([self, c, { ...d, isFinal: true, text: "Нет" }]);
  expect(final[3]).toBe("› (^_^):\tНет");
  expect(final.slice(0, 3)).toEqual(fourth.slice(0, 3));
});

test("metadata cannot rewrap a multi-line turn or overwrite its neighbour", () => {
  const live = new LiveConversation();
  const a = { ...caption("И вот мы опять идём в магазин за продуктами и хлебом"), turnId: "t1" };
  const b = { ...caption("Вместе"), turnId: "t2" };
  const first = live.update([a, b]).split("\n");
  const second = live
    .update([{ ...a, speakerName: "", speaker: { kind: "voice", icon: 0 }, direction: 37 }, b])
    .split("\n");
  expect(second[0]).toBe(first[0].replace("Я:", "<< (^_^):"));
  expect(second.slice(1)).toEqual(first.slice(1));
  expect(first[1]).toMatch(/^  \t\S/u);
  // A fresh wrap (including after a new partial) must be independent of the label too.
  const body = (lines: string[]) => lines.map((line) => line.split("\t")[1]);
  for (const direction of [37, -37, undefined]) {
    const voice = {
      ...a,
      speakerName: "",
      speaker: { kind: "voice" as const, icon: 12 },
      direction,
    };
    const fresh = new LiveConversation().update([voice, b]).split("\n");
    expect(body(fresh)).toEqual(body(first));
  }
});

test("uses the full speech field for the park example and wraps only the next word", () => {
  const live = new LiveConversation();
  const first = "Пойдём через парк? Там сейчас тихо и можно";
  const lines = live.update([caption(first + " спокойно поговорить.")]).split("\n");
  expect(lines[0]).toBe("  Я:\t" + first);
  expect(lines[1]).toBe("› \tспокойно поговорить.");
});

test("a 452 px line fits even past 45 characters; one extra glyph wraps the word", () => {
  const first = "г".repeat(48); // 432 px + 5 px space + 15 px щ
  const render = (word: string) =>
    new LiveConversation().update([caption(first + " " + word)]).split("\n");
  expect(render("щ")[0]).toBe("› Я:\t" + first + " щ");
  expect(render("щи").slice(0, 2)).toEqual(["  Я:\t" + first, "› \tщи"]);
});

test("wide Cyrillic is wrapped by the client before hardware clipping", () => {
  const live = new LiveConversation();
  const text = "Щ".repeat(45);
  const lines = live.update([caption(text)]).split("\n");
  expect(lines.filter(Boolean).at(-1)).toMatch(/^› /u);
  expect(lines.filter(Boolean).length).toBeGreaterThan(1);
  expect(lines.join("").replaceAll(/[^Щ]/gu, "")).toBe(text);
});

const compact = { ...defaults, layout: "compact" as const };
const speech = (screen: string) => screen.split("\n").map((line) => line.split("\t")[1] ?? "");

test("compact block is a fixed three-row ring with the same in-place rules", () => {
  const live = new LiveConversation();
  const show = (rows: ReturnType<typeof turn>[]) => live.update(rows, compact);
  expect(speech(show(history(2)))).toEqual(["Слово 1", "Слово 2", ""]);
  expect(speech(show(history(4)))).toEqual(["Слово 4", "Слово 2", "Слово 3"]);
  expect(cursor(show(history(4)).split("\n"))).toBe(1);
  const relabeled = history(4).map((row, i) => (i === 1 ? { ...row, speakerName: "Друг" } : row));
  expect(speech(show(relabeled))).toEqual(["Слово 4", "Слово 2", "Слово 3"]);
  expect(show([...history(4), turn(5, "да ".repeat(120))]).split("\n")).toHaveLength(3);
});

test("switching the number of rows re-places the same speech, both ways", () => {
  const live = new LiveConversation();
  const full = live.update(history(5));
  expect(speech(live.render(compact))).toEqual(["Слово 4", "Слово 5", "Слово 3"]);
  expect(live.render(defaults)).toBe(full);
  // The next snapshot keeps working on the new block without replaying anything.
  expect(speech(live.update(history(6), compact))).toEqual(["Слово 4", "Слово 5", "Слово 6"]);
});

test("switching rows never brings back cleared or late history", () => {
  const live = new LiveConversation();
  live.update(history(4));
  live.clear();
  expect(live.render(compact)).toBe("");
  expect(live.update(history(4), defaults)).toBe("");
  expect(speech(live.update(history(5), compact))).toEqual(["Слово 5", "", ""]);
  expect(speech(live.render(defaults)).filter(Boolean)).toEqual(["Слово 5"]);
  // A muted turn that returns is history: it never had a place on the screen.
  const late = new LiveConversation();
  late.update([{ ...turn(1), muted: true }, turn(2)]);
  late.update([turn(1), turn(2)]);
  expect(speech(late.render(compact)).filter(Boolean)).toEqual(["Слово 2"]);
});

test("cleared speech stays hidden across a reconnect and both row counts", () => {
  const live = new LiveConversation();
  live.update(history(4), compact);
  live.clear();
  live.reset();
  expect(live.update(history(4), compact)).toBe("");
  expect(live.render(defaults)).toBe("");
  // Only the continued tail gets a place, and keeps it when the rows change.
  const continued = [...history(3), turn(4, "Слово 4 и ещё")];
  expect(speech(live.update(continued, defaults)).filter(Boolean)).toEqual(["Слово 4 и ещё"]);
  expect(speech(live.render(compact)).filter(Boolean)).toEqual(["Слово 4 и ещё"]);
});
