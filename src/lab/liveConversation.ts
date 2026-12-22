import { CaptionRing, type Caption } from "./captions";

import { defaults, type Preferences } from "./preferences";

export const SLOT_COUNT = 8;
export const COMPACT_SLOT_COUNT = 3;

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

// `placed` marks speech written to the screen since the last clear.
type Turn = { row: Caption; id: number; cleared?: string; placed?: boolean };

const CLEARED_LIMIT = 100;
const words = (text: string): string[] =>
  text
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .match(/[\p{L}\p{N}]+/gu) ?? [];
const clearedKey = (row: Caption) => row.turnId ?? "text:" + words(row.text).join(" ");

// A replay, punctuation or a same-length correction of cleared speech is not new
// speech. A reused ID with unrelated text belongs to a restarted Android session.
function stale(text: string, cleared: string) {
  const now = words(text);
  const old = words(cleared);
  return now.length <= old.length && (!now.length || now.some((word) => old.includes(word)));
}

/** Android sends a rolling window, not a stream of new rows. Speaker IDs are
 * not utterance IDs. Only the live tail can advance the physical cursor. */
export class LiveConversation {
  private capacity = SLOT_COUNT;
  private ring = new CaptionRing(layout, SLOT_COUNT);
  private previous: Turn[] = [];
  private sequence = 0;
  private speakerNumbers = new Map<string, number>();
  // Survives reset(): after a reconnect Android replays the same turns.
  private dismissed = new Map<string, string>();

  clear() {
    // Keep the snapshot anchors, not the old screen. A heartbeat must not
    // bring the cleared conversation back; a new turn starts at slot one.
    for (const turn of this.previous) {
      turn.cleared = turn.row.text;
      turn.placed = false;
      this.dismissed.delete(clearedKey(turn.row));
      this.dismissed.set(clearedKey(turn.row), turn.row.text);
    }
    for (const key of this.dismissed.keys()) {
      if (this.dismissed.size <= CLEARED_LIMIT) break;
      this.dismissed.delete(key);
    }
    this.ring = new CaptionRing(layout, this.capacity);
  }

  reset() {
    this.ring = new CaptionRing(layout, this.capacity);
    this.previous = [];
    this.sequence = 0;
    this.speakerNumbers.clear();
  }

  // Changing the number of rows re-places the same speech. Cleared turns and
  // late history never had a place, so they do not come back.
  private fit(settings: Preferences) {
    const capacity = settings.layout === "compact" ? COMPACT_SLOT_COUNT : SLOT_COUNT;
    if (capacity === this.capacity) return;
    this.capacity = capacity;
    this.ring = new CaptionRing(layout, capacity);
    for (const turn of this.previous) if (turn.placed) this.ring.update(turn.row, turn.id, true);
  }

  update(rows: Caption[], settings: Preferences = defaults): string {
    this.fit(settings);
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
      const id = old?.id ?? ++this.sequence;
      // Without IDs, equal text is only known to be a replay right after reset.
      const cleared = old
        ? old.cleared
        : row.turnId || !previous.length
          ? this.dismissed.get(clearedKey(row))
          : undefined;
      if (cleared !== undefined) {
        if (stale(row.text, cleared)) return { id, row, cleared };
        this.dismissed.delete(clearedKey(old?.row ?? row));
      }
      if (old) {
        let { placed } = old;
        const changed = old.row.text !== row.text || old.row.isFinal !== row.isFinal;
        if (cleared !== undefined && i === current.length - 1) {
          this.ring.update(row, id, true);
          placed = true;
        } else if (changed && this.ring.isTail(id)) {
          if (!old.row.isFinal && i + 1 < current.length && i + 1 >= firstNew) {
            this.ring.shareTail(id, current.slice(i + 1));
          }
          this.ring.update(row, id, true);
        } else this.ring.correct(id, old.row, row);
        return { id, row, placed };
      }
      // A restored/inserted historical turn must not consume a live slot.
      const placed = i >= firstNew;
      if (placed) {
        this.ring.update(row, id, true);
      }
      return { id, row, placed };
    });
    return this.render(settings);
  }

  render(settings: Preferences): string {
    this.fit(settings);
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
