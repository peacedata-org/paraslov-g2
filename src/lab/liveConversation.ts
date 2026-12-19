import { CaptionRing, type Caption } from "./captions";

import { defaults, type Preferences } from "./preferences";

export const SLOT_COUNT = 8;

// Native advances measured in the G2 simulator (0.9.5). A 52-character line
// of wide Cyrillic can overflow even though a line of narrow letters fits.
const advances = new Map<string, number>();
[
  ":!l|",
  " .,;Iij",
  '()t"',
  "1fr",
  "›J",
  "г_Lkz",
  "кГ-…<>^EFTceos",
  "2еёзопстухэяCSabdghnpquvxy",
  "03456789абвдийлнрцчьЕЁЗТЧ?BDGHKNOPQRUZ«»",
  "жфъАБВКНПРСУХЦЬЭЯAVXY",
  "мшыюИЙЛО",
  "щДЪ—w",
  "МФШЫMWm",
  "ЖЩЮ",
].forEach((group, i) => {
  for (const char of group) advances.set(char, i + 4);
});

export const SPEAKER_WIDTH = 88;
export const TEXT_WIDTH = 544 - SPEAKER_WIDTH - 4;
function measurePixels(text: string) {
  let pixels = 0;
  for (const char of text) pixels += advances.get(char) ?? 24;
  return pixels;
}

const layout = {
  width: TEXT_WIDTH,
  measure: measurePixels,
  directionThreshold: 17,
  speakerColumn: true,
};
function visible(row: Caption): Caption {
  return row.uncertain || row.overlap || row.speaker?.kind === "unknown"
    ? {
        ...row,
        speakerName: "",
        uncertain: false,
        overlap: false,
        speaker: { kind: "voice", icon: 9 },
      }
    : row;
}

export function ownSpeech(row: Caption) {
  return (
    !row.overlap &&
    !row.uncertain &&
    row.speaker?.kind !== "unknown" &&
    (row.speaker?.kind === "self" || /^(я|я говорю|self)$/iu.test(row.speakerName.trim()))
  );
}

type Turn = { row: Caption; id: number };

/** Android sends a rolling window, not a stream of new rows. Speaker IDs are
 * not utterance IDs. Only the live tail can advance the physical cursor. */
export class LiveConversation {
  private ring = new CaptionRing(layout, SLOT_COUNT);
  private previous: Turn[] = [];
  private sequence = 0;
  private speakerNumbers = new Map<string, number>();
  private clearedTail?: number;

  clear() {
    // Keep the snapshot anchors, not the old screen. A heartbeat must not
    // bring the cleared conversation back; a new turn starts at slot one.
    this.clearedTail = this.previous.at(-1)?.id;
    this.ring = new CaptionRing(layout, SLOT_COUNT);
  }

  reset() {
    this.ring = new CaptionRing(layout, SLOT_COUNT);
    this.previous = [];
    this.sequence = 0;
    this.clearedTail = undefined;
    this.speakerNumbers.clear();
  }

  update(rows: Caption[], settings: Preferences = defaults): string {
    const current = rows
      .filter((row) => !row.muted && row.text.trim() && (settings.self || !ownSpeech(row)))
      .map(visible);
    if (!current.length) {
      this.reset();
      return "";
    }
    const previous = this.previous;
    const tail = previous.at(-1);
    // Match retained turns in order even when Android drops the oldest one.
    // Never use the array index as the ring position or replay the prefix.
    let from = 0;
    let firstNew = 0;
    const retained = current.map((row, position) => {
      const index = previous.findIndex((old, i) =>
        row.turnId
          ? old.row.turnId === row.turnId
          : i >= from && !old.row.turnId && old.row.text === row.text,
      );
      if (index < 0) return undefined;
      from = index + 1;
      firstNew = position + 1;
      return previous[index];
    });
    // Legacy snapshots have no IDs. Only infer positional corrections if
    // there is an unchanged anchor and no evidence that the window shifted.
    if (
      previous.length === current.length &&
      firstNew > 0 &&
      retained.every((old, i) => !old || old === previous[i])
    ) {
      for (let i = 0; i < current.length; i++) {
        if (!current[i].turnId && !previous[i].row.turnId) retained[i] ??= previous[i];
      }
    }
    // Re-segmenting a live partial can replace its Android ID. Reuse its
    // local slot when the preceding turn still anchors the replacement.
    if (
      tail &&
      !tail.row.isFinal &&
      from === previous.length - 1 &&
      firstNew < current.length &&
      !retained[firstNew] &&
      !rows.some((row) => row.muted && row.turnId && row.turnId === tail.row.turnId)
    ) {
      retained[firstNew] = tail;
    }
    for (const old of previous) if (!retained.includes(old)) this.ring.forget(old.id);

    this.previous = current.map((row, i) => {
      const old = retained[i];
      if (old) {
        const changed = old.row.text !== row.text || old.row.isFinal !== row.isFinal;
        if (old.id === this.clearedTail && old.row.text !== row.text && i === current.length - 1) {
          this.clearedTail = undefined;
          this.ring.update(row, old.id, true);
        } else if (changed && this.ring.isTail(old.id)) {
          if (!old.row.isFinal && i + 1 < current.length && i + 1 >= firstNew) {
            this.ring.shareTail(old.id, current.slice(i + 1));
          }
          this.ring.update(row, old.id, true);
        } else this.ring.correct(old.id, old.row, row);
        return { id: old.id, row };
      }
      const id = ++this.sequence;
      // A restored/inserted historical turn must not consume a live slot.
      if (i >= firstNew) {
        this.clearedTail = undefined;
        this.ring.update(row, id, true);
      }
      return { id, row };
    });
    return this.render(settings);
  }

  render(settings: Preferences): string {
    return this.ring.render((line, id) => {
      const split = line.indexOf("\t");
      if (split <= 0) return line;
      const tag = line.slice(0, split - 1);
      const left = tag.startsWith("<< ");
      const right = tag.endsWith(" >>");
      let face = tag.replace(/^<< | >>$/gu, "");
      if (face !== "Я" && settings.speakers !== "faces") {
        const row = this.previous.find((turn) => turn.id === id)?.row;
        const key = row?.speaker?.id || row?.speakerName || face;
        if (!this.speakerNumbers.has(key))
          this.speakerNumbers.set(key, this.speakerNumbers.size + 1);
        face = settings.speakers === "hidden" ? "" : "№" + this.speakerNumbers.get(key);
      }
      return (
        (settings.direction && left ? "<< " : "") +
        face +
        (settings.direction && right ? " >>" : "") +
        ":" +
        line.slice(split)
      );
    });
  }
}
