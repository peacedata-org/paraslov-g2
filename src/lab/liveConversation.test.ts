import { describe, expect, test } from "vite-plus/test";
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

test("switching the number of rows shows the same speech, both ways", () => {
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

const switched = (live: LiveConversation) => {
  live.render(compact);
  return live.render(defaults);
};

test("switching rows keeps the gap and reservation of a shortened partial", () => {
  const live = new LiveConversation();
  const base = history(8);
  live.update(base);
  const long = live.update([...base, turn(9, "да ".repeat(16).trim(), false)]);
  expect(switched(live)).toBe(long);
  const short = live.update([...base, turn(9, "Да")]);
  expect(speech(short).slice(0, 2)).toEqual(["", "Да"]);
  expect(switched(live)).toBe(short);
  const next = live.update([...base, turn(9, "Да"), turn(10)]);
  expect(speech(next).slice(0, 3)).toEqual(["", "Да", "Слово 10"]);
  expect(cursor(next.split("\n"))).toBe(3);
});

test("switching rows keeps the cursor after the window drops a turn", () => {
  const live = new LiveConversation();
  const base = history(22);
  let screen = "";
  for (let n = 1; n <= 21; n++) screen = live.update(base.slice(Math.max(0, n - 20), n));
  expect(cursor(screen.split("\n"))).toBe(5);
  expect(switched(live)).toBe(screen);
  expect(cursor(live.update(base.slice(2)).split("\n"))).toBe(6);
});

test("switching rows does not restore overwritten turns after a retraction", () => {
  const live = new LiveConversation();
  live.update(history(11));
  expect(live.update(history(3))).toBe("");
  expect(live.render(compact)).toBe("");
  expect(live.render(defaults)).toBe("");
});

test.each([["Я хочу кофе"], ["Я", "Я хочу", "Я хочу кофе"]])(
  "a restarted session reusing a cleared ID is shown (%s)",
  (...partials) => {
    const live = new LiveConversation();
    live.update([turn(1, "Я закажу такси")]);
    live.clear();
    live.reset();
    let screen = "";
    for (const text of partials) screen = live.update([turn(1, text, false)]);
    expect(speech(screen)[0]).toBe("Я хочу кофе…");
  },
);

test("an unrelated replacement of a cleared partial is shown", () => {
  const live = new LiveConversation();
  live.update([turn(1, "Я дома", false)]);
  live.clear();
  expect(speech(live.update([turn(2, "Я ухожу")]))[0]).toBe("Я ухожу");
});

test("a re-segmented cleared partial stays hidden across a reconnect", () => {
  const live = new LiveConversation();
  live.update([turn(1, "Секрет", false)]);
  live.clear();
  expect(live.update([turn(2, "Секрет.")])).toBe("");
  live.reset();
  expect(live.update([turn(2, "Секрет.")])).toBe("");
});

test.each([
  ["Привет", "Привет!"],
  ["северозапад", "северо-запад"],
])("punctuation does not bring back cleared %s", (before, after) => {
  for (const row of [(text: string) => caption(text), (text: string) => turn(1, text)]) {
    const live = new LiveConversation();
    live.update([row(before)]);
    live.clear();
    expect(live.update([row(after)])).toBe("");
    live.reset();
    expect(live.update([row(after)])).toBe("");
  }
});

test("an extended final and the next turn in one snapshot are both shown after a clear", () => {
  const live = new LiveConversation();
  live.update([turn(1, "Закажи", false)]);
  live.clear();
  const screen = live.update([turn(1, "Закажи такси"), turn(2, "Хорошо")]);
  expect(speech(screen).slice(0, 3)).toEqual(["Закажи такси", "Хорошо", ""]);
  expect(speech(live.render(compact))).toEqual(["Закажи такси", "Хорошо", ""]);
});

// Every way a cleared turn can come back with something else in it.
const afterClear = {
  "a reused ID after a reconnect": (before: string, after: string) => {
    const live = new LiveConversation();
    live.update([turn(1, before)]);
    live.clear();
    live.reset();
    return { live, screen: live.update([turn(1, after)]) };
  },
  "a replaced partial ID": (before: string, after: string) => {
    const live = new LiveConversation();
    live.update([turn(1, before, false)]);
    live.clear();
    return { live, screen: live.update([turn(2, after)]) };
  },
  "the same live ID": (before: string, after: string) => {
    const live = new LiveConversation();
    live.update([turn(1, before, false)]);
    live.clear();
    return { live, screen: live.update([turn(1, after)]) };
  },
  "legacy rows after a reconnect": (before: string, after: string) => {
    const live = new LiveConversation();
    live.update([caption(before)]);
    live.clear();
    live.reset();
    return { live, screen: live.update([caption(after)]) };
  },
};

describe.each(Object.entries(afterClear))("after a clear, %s", (_, replay) => {
  test.each([
    ["Я хочу кофе", "Я хочу чай"],
    ["Я хочу чай", "Я хочу"],
    ["Я не пойду", "Я пойду"],
    ["Я пойду", "Я не пойду"],
    ["Кот видит пса", "Пёс видит кота"],
    ["Петя ждёт, а не Маша", "Маша ждёт, а не Петя"],
    ["Это не мой", "Это немой"],
    ["Буду в пять", "Буду в 6"],
    ["На улице -5", "На улице 5"],
    ["Нужно 1,5", "Нужно 15"],
    ["Нужно 1 5", "Нужно 15"],
    ["Нужно 1-5", "Нужно 15"],
    ["Скидка 5%", "Скидка 5"],
    ["На улице -  5", "На улице 5"],
    ["На улице - пять", "На улице 5"],
    ["На улице -  пять", "На улице 5"],
    ["На улице −5", "На улице 5"],
    ["На улице −  5", "На улице 5"],
    ["На улице − пять", "На улице 5"],
  ])("shows new speech: %s → %s", (before, after) => {
    const { live, screen } = replay(before, after);
    expect(speech(screen)[0]).toBe(after);
    expect(speech(live.render(compact))[0]).toBe(after);
  });

  test.each([
    ["Я хочу кофе", "я хочу, КОФЕ!"],
    ["Всё готово", "Все готово..."],
    ["Кто-то пришёл", "Ктото пришел."],
    ["Москва — столица", "Москва, столица"],
    ["Нужно 1,5", "Нужно: 1,5."],
    ["Встретимся в пять", "Встретимся в 5."],
    ["Москва столица", "Москва—столица!"],
    ["Кто-то", "Кто–то!"],
    ["Нужно 5", "Нужно:5."],
    ["Москва - «Спартак»", "Москва, Спартак"],
  ])("hides a repeat: %s → %s", (before, after) => {
    const { live, screen } = replay(before, after);
    expect(screen).toBe("");
    expect(live.render(compact)).toBe("");
  });
});

// Legacy rows carry no ID: only their order tells a repeat from the next reply.
const shown = (live: LiveConversation, screen: string) => {
  const other = speech(live.render(compact)).filter(Boolean);
  expect(other).toEqual(speech(screen).filter(Boolean));
  return other;
};
const clearedLegacy = (rows: ReturnType<typeof caption>[], reconnect: boolean) => {
  const live = new LiveConversation();
  live.update(rows);
  live.clear();
  if (reconnect) live.reset();
  return live;
};

describe.each([false, true])("legacy rows after a clear (reconnect: %s)", (reconnect) => {
  test.each(["Да", "Да!"])("an extended cleared partial and a next «%s» are both shown", (next) => {
    const live = clearedLegacy([caption("Да", false)], reconnect);
    const rows = [caption("Да, конечно"), caption(next)];
    for (let i = 0; i < 2; i++)
      expect(shown(live, live.update(rows))).toEqual(["Да, конечно", next]);
  });

  test("restyled repeats pair up in order and only a further one is new", () => {
    const live = clearedLegacy([caption("Да"), caption("Да!")], reconnect);
    const repeat = [caption("Да!"), caption("Да!")];
    expect(live.update(repeat)).toBe("");
    expect(live.update(repeat)).toBe("");
    for (let i = 0; i < 2; i++)
      expect(shown(live, live.update([...repeat, caption("Да!")]))).toEqual(["Да!"]);
  });

  test("cleared repeats survive a second reconnect", () => {
    const live = clearedLegacy([caption("Да"), caption("Нет")], reconnect);
    live.reset();
    expect(live.update([caption("Да."), caption("Нет!")])).toBe("");
    live.reset();
    live.reset();
    expect(live.update([caption("Да"), caption("Нет")])).toBe("");
  });
});

test.each([
  ["turn IDs", turn(1, "Закажи", false), turn(1, "Закажи такси"), turn(2, "Да")],
  ["legacy rows", caption("Закажи", false), caption("Закажи такси"), caption("Да")],
])("%s: an overlapped partial finishes after a later final", (_, partial, final, later) => {
  const live = new LiveConversation();
  live.update([partial, later]);
  live.clear();
  for (let i = 0; i < 2; i++)
    expect(shown(live, live.update([final, later]))).toEqual(["Закажи такси"]);
});

const LONG = "Отправь пожалуйста деньги на счёт";
const HEAD = LONG + " только";
const screens = (live: LiveConversation) =>
  [defaults, compact].map((settings) => live.render(settings).split("\n"));

describe.each([
  ["turn IDs", turn],
  ["legacy rows", (_: number, text: string, final = true) => caption(text, final)],
])("%s: a cleared turn revived behind a growing one", (_, row) => {
  test("goes above it without moving it, and it keeps growing with the cursor", () => {
    const live = new LiveConversation();
    live.update([row(1, "Закажи", false)]);
    live.clear();
    const growing = row(2, LONG, false);
    live.update([row(1, "Закажи", false), growing]);
    const before = screens(live);

    const revived = [row(1, "Закажи такси"), growing];
    live.update(revived);
    const after = screens(live);
    for (const [ring, lines] of after.entries()) {
      expect(speech(lines.join("\n"))).toEqual([
        LONG + "…",
        ...Array<string>(lines.length - 2).fill(""),
        "Закажи такси",
      ]);
      expect(lines[0]).toBe(before[ring][0]);
      expect(cursor(lines)).toBe(1);
    }
    live.update(revived);
    expect(screens(live)).toEqual(after);

    const grown = [row(1, "Закажи такси"), row(2, HEAD + " завтра")];
    live.update(grown);
    const done = screens(live);
    for (const lines of done) {
      expect(speech(lines.join("\n")).slice(0, 2)).toEqual([HEAD, "завтра"]);
      expect(speech(lines.join("\n")).at(-1)).toBe("Закажи такси");
      expect(cursor(lines)).toBe(2);
    }
    live.update(grown);
    expect(screens(live)).toEqual(done);

    live.update([row(1, "Закажи такси домой"), grown[1]]);
    for (const [ring, lines] of screens(live).entries()) {
      expect(speech(lines.join("\n")).at(-1)).toBe("Закажи такси домой");
      expect(lines.slice(0, -1)).toEqual(done[ring].slice(0, -1));
    }
  });
});

test("a revived turn with no free row above moves only the growing tail", () => {
  const live = new LiveConversation();
  live.update([turn(1, "Закажи", false)]);
  live.clear();
  const rows = [turn(1, "Закажи", false), turn(2, "Первый"), turn(3, LONG, false)];
  live.update(rows.slice(0, 2));
  live.update(rows);
  live.update([turn(1, "Закажи такси"), ...rows.slice(1)]);
  for (const lines of screens(live)) {
    expect(speech(lines.join("\n")).slice(0, 3)).toEqual(["Первый", "Закажи такси", LONG + "…"]);
    expect(cursor(lines)).toBe(3);
  }
  live.update([turn(1, "Закажи такси"), turn(2, "Первый"), turn(3, HEAD + " завтра")]);
  const [full, short] = screens(live).map((lines) => speech(lines.join("\n")));
  expect(full.slice(0, 5)).toEqual(["Первый", "Закажи такси", HEAD, "завтра", ""]);
  expect(short).toEqual(["завтра", "Закажи такси", HEAD]);
});

test("a revived turn never overwrites a tail that fills the ring", () => {
  const live = new LiveConversation();
  live.update([turn(1, "Закажи", false)]);
  live.clear();
  const long = turn(2, "да ".repeat(60).trim(), false);
  live.update([turn(1, "Закажи", false), long]);
  const [, short] = screens(live);
  live.update([turn(1, "Закажи такси"), long]);
  const [full, after] = screens(live);
  expect(after).toEqual(short);
  expect(speech(full.join("\n"))).toContain("Закажи такси");
});

test("new legacy text before a cleared repeat is shown after a reconnect", () => {
  const live = clearedLegacy([caption("Да", false)], true);
  const rows = [caption("Нет, конечно"), caption("Да!")];
  for (let i = 0; i < 2; i++) expect(shown(live, live.update(rows))).toEqual(["Нет, конечно"]);
  live.reset();
  expect(shown(live, live.update(rows))).toEqual(["Нет, конечно"]);
});

test("new legacy text between cleared rows does not raise them after a reconnect", () => {
  const live = clearedLegacy([caption("Один"), caption("Два")], true);
  const rows = [caption("Один"), caption("Новое"), caption("Два")];
  for (let i = 0; i < 2; i++) expect(shown(live, live.update(rows))).toEqual(["Новое"]);
});
