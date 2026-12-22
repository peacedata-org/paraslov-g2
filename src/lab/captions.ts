// Deliberately smaller than AppUiState: no contact IDs, voice profiles or audio.
export type Caption = {
  turnId?: string;
  speakerName: string;
  text: string;
  isFinal: boolean;
  overlap: boolean;
  uncertain: boolean;
  speakerChange: boolean;
  muted?: boolean;
  direction?: number;
  speaker?: { kind: "self" | "contact" | "voice" | "unknown"; icon?: number; id?: string };
};

// Snapshots, not append events: retractions, corrected partials and pauses replace the old view.
export function decodeSnapshot(input: unknown): Caption[] | null {
  return decodeEnvelope(input)?.captions ?? null;
}

export function decodeEnvelope(input: unknown): { captions: Caption[]; diagId?: number } | null {
  if (typeof input !== "string" || input.length > 65_536) return null;
  try {
    const data = JSON.parse(input);
    if (data?.version !== 1 || !Array.isArray(data.captions)) return null;
    // Be lenient on size: keep the newest 20 rows and the tail of long texts instead of rejecting.
    data.captions = data.captions.slice(-20);
    for (const row of data.captions) {
      // Legacy companions omit the session-scoped ID. A malformed optional
      // ID must not invalidate an otherwise useful snapshot.
      if (row && (typeof row.turnId !== "string" || !/^t[1-9][0-9]{0,18}$/u.test(row.turnId)))
        delete row.turnId;
      if (typeof row?.text === "string" && row.text.length > 512) row.text = row.text.slice(-512);
      if (
        typeof row?.text !== "string" ||
        typeof row.speakerName !== "string" ||
        row.speakerName.length > 80 ||
        (row.speaker !== undefined &&
          (!row.speaker ||
            typeof row.speaker !== "object" ||
            !["self", "contact", "voice", "unknown"].includes(row.speaker.kind) ||
            (row.speaker.id !== undefined &&
              (typeof row.speaker.id !== "string" || row.speaker.id.length > 80)) ||
            (row.speaker.icon !== undefined &&
              (!Number.isInteger(row.speaker.icon) ||
                row.speaker.icon < 0 ||
                row.speaker.icon >= 30)))) ||
        (row.direction !== undefined &&
          (typeof row.direction !== "number" ||
            !Number.isFinite(row.direction) ||
            Math.abs(row.direction) > 90)) ||
        (row.muted !== undefined && typeof row.muted !== "boolean") ||
        ![row.isFinal, row.overlap, row.uncertain, row.speakerChange].every(
          (v) => typeof v === "boolean",
        )
      )
        return null;
    }
    const { diagId } = data;
    return {
      captions: data.captions,
      diagId: Number.isInteger(diagId) && diagId > 0 && diagId <= 0x7fffffff ? diagId : undefined,
    };
  } catch {
    return null;
  }
}

function clean(value: string) {
  return value.replace(/\s+/gu, " ").trim();
}

export function wrapCaption(row: Caption, width = 26): string[] {
  const name = row.overlap
    ? "Вместе"
    : row.speakerChange
      ? "Смена голоса"
      : row.uncertain
        ? "Неизвестный"
        : clean(row.speakerName) || "Собеседник";
  const text = clean(row.text);
  if (!text) return [];
  const marker =
    row.direction === undefined
      ? ""
      : row.direction >= 27
        ? "< "
        : row.direction <= -27
          ? "> "
          : "· ";
  const words = `${marker}${name}: ${text}${row.isFinal ? "" : "…"}`.split(" ");
  const lines = [""];
  for (const word of words) {
    for (const chunk of word.match(new RegExp(`.{1,${width}}`, "gu")) ?? []) {
      const last = lines.length - 1;
      if (lines[last] && lines[last].length + 1 + chunk.length > width) lines.push(chunk);
      else lines[last] = lines[last] ? `${lines[last]} ${chunk}` : chunk;
    }
  }
  return lines;
}

// A scroll is line-based: retain the newest lines at the bottom.
export function formatCaptions(rows: Caption[], maxLines = 8, width = 26) {
  const lines = rows.flatMap((row) => wrapCaption(row, width));
  return lines.slice(-maxLines).join("\n") || "Ожидаю речь…";
}

// Snapshot rows are chronological; turn numbers map them to fixed circular zones.
export function formatSlots(rows: Caption[], turn: number, width = 26): string {
  const slots = Array.from({ length: 3 }, () => ["", "", ""]);
  rows.forEach((row, index) => {
    const number = turn - (rows.length - 1 - index);
    const lines = wrapCaption(row, width - 2);
    // Preserve the name and the newest words when a long turn exceeds its zone.
    const visible = lines.length > 3 ? [lines[0], ...lines.slice(-2)] : lines;
    slots[((number % 3) + 3) % 3] = [
      `${number === turn ? "› " : "  "}${visible[0] ?? ""}`,
      `  ${visible[1] ?? ""}`,
      `  ${visible[2] ?? ""}`,
    ];
  });
  return slots.flat().join("\n");
}

// Calibrated on G2 hardware, 2026-12-17; prefixes and markers count too.
export const NATIVE_COLS = 46;
// Short, visually varied faces; indices remain stable for the lifetime of a session.
export const EMOTICONS = [
  "(^_^)",
  "(^o^)",
  "(^▽^)",
  "(^ω^)",
  "(^.^)",
  "(^-^)",
  "(>_<)",
  "(>o<)",
  "(T_T)",
  "(o_o)",
  "(O_O)",
  "(・_・)",
  "(・ω・)",
  "(・∀・)",
  "(・▽・)",
  "(・o・)",
  "(-_-)",
  "(-.-)",
  "(-o-)",
  "(=_=)",
  "(=o=)",
  "(x_x)",
  "(x.o)",
  "(@_@)",
  "(@o@)",
  "(*_*)",
  "(*o*)",
  "(+_+)",
  "(#+#)",
  "($_$)",
  "(!o!)",
  "(♥_♥)",
  "(♡o♡)",
  "(♥ω♥)",
  "(♡▽♡)",
  "(☆_☆)",
  "(★o★)",
  "(★ω★)",
  "(☆▽☆)",
  "(=^.^=)",
  "(=^o^=)",
  "(=^ω^=)",
  "(ノ_<)",
  "(ノωヽ)",
  "(つ_⊂)",
  "(つω⊂)",
  "(つo⊂)",
  "(；_；)",
  "(；o；)",
  "(；ω；)",
  "(；▽；)",
  "(≧▽≦)",
  "(≧ω≦)",
  "(≧o≦)",
  "(￣▽￣)",
  "(￣ω￣)",
  "(￣o￣)",
  "(¬_¬)",
  "(¬o¬)",
  "(°_°)",
  "(°o°)",
  "(°▽°)",
  "(○_○)",
  "(○o○)",
  "(○▽○)",
  "(●_●)",
  "(●o●)",
  "(●ω●)",
  "(◎_◎)",
  "(◎o◎)",
  "(◎▽◎)",
  "(◇_◇)",
  "(◇o◇)",
  "(◆_◆)",
  "(◆ω◆)",
  "(□_□)",
  "(□o□)",
  "(■_■)",
  "(■o■)",
  "(△_△)",
  "(△o△)",
  "(▽_▽)",
  "(▽o▽)",
  "(∀_∀)",
  "(∀o∀)",
  "(ω_ω)",
  "(ωoω)",
  "(ツ)",
  "(シ)",
  "(メ_メ)",
  "(ロ_ロ)",
  "(ロoロ)",
  "(ヮ_ヮ)",
  "(ヮoヮ)",
  "\\(^o^)/",
  "\\(>_<)/",
  "\\(T_T)/",
  "o(^_^)o",
  "o(>_<)o",
  "p(^_^)q",
  "d(^_^)b",
  "v(^_^)v",
  "m(_ _)m",
  "<(^_^)>",
  "~(^o^)~",
  "(^_^)/",
  "(T_T)/",
  "(^o^)/",
  "(>_<)/",
  "(^_^)/~",
  "(o_o)!",
  "(O_O)?",
  "(*_*)!",
  "(@_@)?",
  "(-_-)...",
  "(=_=)z",
  "(-.-)Z",
  "(>_<)!",
  "(^3^)",
  "(*3*)",
  "(>3<)",
  "(^з^)",
  "(・3・)",
  "(^з^)-",
  "(T_T);",
  "(^_^);",
];
export type CaptionLayout = {
  width: number;
  measure: (text: string) => number;
  speakerColumn?: boolean;
  showNames?: boolean;
  directionThreshold?: number;
  bitmap?: boolean;
};
export function nativeMeasure(text: string): number {
  return Array.from(text).reduce((width, char) => {
    const code = char.codePointAt(0)!;
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff01 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x20000 && code <= 0x3fffd);
    return width + (wide ? 2 : 1);
  }, 0);
}
export function speakerId(name: string): number {
  let hash = 2166136261;
  for (const c of name) hash = Math.imul(hash ^ c.codePointAt(0)!, 16777619);
  return hash >>> 0;
}
function identity(row: Caption, showNames = false, directionThreshold = 27): string {
  const name = clean(row.speakerName);
  const ambiguous = row.uncertain || row.overlap;
  const self = !ambiguous && (row.speaker?.kind === "self" || /^(я|я говорю|self)$/iu.test(name));
  const unknown = ambiguous || row.speaker?.kind === "unknown" || (!row.speaker && !name);
  const hash = speakerId(row.speaker?.id || name || "unknown");
  const icon = row.speaker?.icon;
  const glyph = self
    ? "Я"
    : unknown
      ? "(?_?)"
      : EMOTICONS[
          Number.isInteger(icon) && icon! >= 0 && icon! < 30 ? icon! : hash % EMOTICONS.length
        ];
  const arrow =
    self || row.direction === undefined ? "" : row.direction >= directionThreshold ? "<< " : "";
  const right =
    !self && row.direction !== undefined && row.direction <= -directionThreshold ? " >>" : "";
  return `${arrow}${glyph}${right}${showNames && name ? ` ${name}` : ""}:`;
}
function measuredWrap(text: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    let part = word;
    if (line && measure(`${line} ${part}`) > width) {
      lines.push(line);
      line = "";
    }
    while (part && measure(part) > width) {
      const chars = Array.from(part);
      let cut = 1;
      while (cut < chars.length && measure(chars.slice(0, cut + 1).join("")) <= width) cut++;
      lines.push(chars.slice(0, cut).join(""));
      part = chars.slice(cut).join("");
    }
    if (part) line = line ? `${line} ${part}` : part;
  }
  if (line) lines.push(line);
  return lines;
}
export function layoutCaption(row: Caption, layout: CaptionLayout, tailLines?: number): string[] {
  const text = clean(row.text);
  if (!text) return [];
  const marker = identity(row, layout.showNames, layout.directionThreshold);
  const body = text + (row.isFinal ? "" : "…");
  if (layout.speakerColumn) {
    // clean() has removed tabs from speech. Keep one explicit column boundary
    // per occupied slot, including continuations with no speaker label.
    return measuredWrap(body, layout.width, layout.measure).map(
      (line, i) => (i === 0 ? marker : "") + "\t" + line,
    );
  }
  const all = measuredWrap(marker + " " + body, layout.width, layout.measure);
  if (tailLines === undefined || all.length <= tailLines) return all;
  // Rewrap the tail with the marker reserved, so no newest words are hidden.
  const words = measuredWrap(`${text}${row.isFinal ? "" : "…"}`, layout.width, layout.measure);
  let tail = words.slice(-(tailLines - 1));
  let first = words[words.length - tailLines] ?? "";
  while (first && layout.measure(`${marker} ${first}`) > layout.width) {
    const split = first.indexOf(" ");
    if (split < 0) {
      tail = [first, ...tail].slice(-(tailLines - 1));
      first = "";
      break;
    }
    first = first.slice(split + 1);
  }
  return [`${marker}${first ? ` ${first}` : ""}`, ...tail];
}
// Absolute positions let growing partials rewrite in place, even across a wrap.
export class CaptionRing {
  private cells: ({ text: string; turn: number; line: number } | undefined)[];
  private turn: number | undefined;
  private start = 0;
  private length = 0;
  constructor(
    private layout: CaptionLayout,
    private capacity: number,
  ) {
    this.cells = Array.from({ length: capacity });
  }
  // A retracted or muted turn may disappear, but never compact its neighbours.
  forget(turn: number) {
    for (let i = 0; i < this.cells.length; i++) {
      if (this.cells[i]?.turn === turn) this.cells[i] = undefined;
    }
  }
  private wrap(row: Caption) {
    // Only inline cursors consume text width. A separate speaker column
    // leaves the full native field available to speech.
    return layoutCaption(
      row,
      this.layout.speakerColumn ? this.layout : { ...this.layout, width: this.layout.width - 2 },
    );
  }
  // Late speaker assignments may replace a prefix, never allocate a slot.
  correct(turn: number, before: Caption, after: Caption) {
    const prefix = (row: Caption) =>
      identity(row, this.layout.showNames, this.layout.directionThreshold);
    const changed = before.text !== after.text || before.isFinal !== after.isFinal;
    if (!changed && prefix(before) === prefix(after)) return;
    const lines = changed ? this.wrap(after) : undefined;
    for (const cell of this.cells) {
      if (cell?.turn !== turn) continue;
      if (lines) cell.text = lines[cell.line] ?? "";
      else if (cell.line === 0) cell.text = prefix(after) + cell.text.slice(prefix(before).length);
    }
  }
  isTail(turn: number) {
    return this.turn === turn;
  }
  // When ASR splits the last partial, its successors can occupy the same
  // range. Reserve only the portion not already covered by those successors.
  shareTail(turn: number, following: Caption[]) {
    if (!this.isTail(turn)) return;
    this.forget(turn);
    for (const row of following) this.length = Math.max(0, this.length - this.wrap(row).length);
  }
  update(row: Caption, turn: number, keepCursor = false) {
    if (this.capacity <= 0) return;
    if (turn !== this.turn) {
      this.start += this.length;
      this.length = 0;
      this.turn = turn;
    }
    const lines = this.wrap(row);
    // Keep the reservation anchored at start. A short revision is aligned
    // to its end; growing back into that gap costs no additional slots.
    if (lines.length < this.length) this.forget(turn);
    this.length = keepCursor ? Math.max(this.length, lines.length) : lines.length;
    const offset = this.start + this.length - lines.length;
    for (let i = Math.max(0, lines.length - this.capacity); i < lines.length; i++) {
      this.cells[(offset + i) % this.capacity] = { text: lines[i], turn, line: i };
    }
  }
  // A revived turn is older than the one holding the cursor, so it goes above
  // it: the tail stays the tail and keeps its room to grow.
  insertBeforeTail(row: Caption, turn: number) {
    const size = this.capacity;
    const room = size - this.length;
    if (room <= 0) return;
    const all = this.wrap(row);
    const lines = all.slice(-room);
    const at = (position: number) => (position + size) % size;
    // Free rows above the tail move nothing. Otherwise only the tail moves down.
    if (lines.some((_, i) => this.cells[at(this.start - 1 - i)])) {
      for (let i = this.length - 1; i >= 0; i--) {
        this.cells[at(this.start + lines.length + i)] = this.cells[at(this.start + i)];
      }
      this.start += lines.length;
    }
    lines.forEach((text, i) => {
      const line = all.length - lines.length + i;
      this.cells[at(this.start - lines.length + i)] = { text, turn, line };
    });
  }
  render(format?: (text: string, turn: number) => string) {
    if (!this.cells.some(Boolean)) return this.layout.speakerColumn ? "" : "Ожидаю речь…";
    const newest = this.length ? (this.start + this.length - 1) % this.capacity : -1;
    return this.cells
      .map((cell, i) => {
        if (!cell) return "";
        const body = format ? format(cell.text, cell.turn) : cell.text;
        return (i === newest ? "› " : "  ") + body;
      })
      .join("\n");
  }
}

export function layoutConversation(
  rows: Caption[],
  turn: number,
  slots: boolean,
  layout: CaptionLayout,
  maxLines: number,
): string {
  if (!slots)
    return (
      rows
        .flatMap((row) => layoutCaption(row, layout))
        .slice(-maxLines)
        .join("\n") || "Ожидаю речь…"
    );
  const ring = new CaptionRing(layout, maxLines);
  rows.forEach((row, i) => ring.update(row, turn - rows.length + 1 + i));
  return ring.render();
}

export const endpoint = "ws://127.0.0.1:17832/demo/v1";

// No write path: the local test service only publishes fixtures.
export function listenToDemo(show: (value: string) => void) {
  const socket = new WebSocket(endpoint);
  let done = false;
  let timeout: ReturnType<typeof setTimeout>;
  function close(reason?: string) {
    if (done) return;
    done = true;
    clearTimeout(timeout);
    socket.close();
    if (reason) show(reason);
  }
  function watchdog() {
    clearTimeout(timeout);
    timeout = setTimeout(() => close("Нет данных от моста\nТап: повторить"), 5000);
  }
  watchdog();
  socket.onmessage = (event) => {
    if (done) return;
    const rows = decodeSnapshot(event.data);
    if (!rows) return close("Ошибка формата\nТап: повторить");
    watchdog();
    show(formatCaptions(rows));
  };
  socket.onerror = socket.onclose = () =>
    close("Мост недоступен\nПроверь ADB reverse\nТап: повторить");
  return () => close();
}
