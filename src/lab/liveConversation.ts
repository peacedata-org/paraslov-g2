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

// `replay`: cleared speech matched across a reconnect or a new ID, not followed in place.
type Turn = { row: Caption; id: number; cleared?: string; replay?: boolean };

const CLEARED_LIMIT = 100;
const words = (text: string): string[] =>
  text
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .match(/[\p{L}\p{N}]+/gu) ?? [];
// Hyphens and spacing are punctuation too: only the letters identify legacy speech.
const clearedKey = (row: Caption) => row.turnId ?? "text:" + words(row.text).join("");

// A replay, punctuation or a same-length correction of cleared speech is not new
// speech. A reused ID with unrelated text belongs to a restarted Android session,
// so without the same live turn most words must match, not just a common "я".
function stale(text: string, cleared: string, replay: boolean) {
  const now = words(text);
  const old = words(cleared);
  if (!now.length || now.join("") === old.join("")) return true;
  if (now.length > old.length) return false;
  const kept = now.filter((word) => old.includes(word)).length;
  return replay ? kept * 2 > now.length : kept > 0;
}

// Both layouts follow every change, so switching never has to re-place speech:
// gaps, cursor and reservations stay where each block really has them.
const blankRings = () => ({
  full: new CaptionRing(layout, SLOT_COUNT),
  compact: new CaptionRing(layout, COMPACT_SLOT_COUNT),
});

/** Android sends a rolling window, not a stream of new rows. Speaker IDs are
 * not utterance IDs. Only the live tail can advance the physical cursor. */
export class LiveConversation {
  private rings = blankRings();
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
      this.dismiss(clearedKey(turn.row), turn.row.text);
    }
    this.rings = blankRings();
  }

  private dismiss(key: string, text: string) {
    this.dismissed.delete(key);
    this.dismissed.set(key, text);
    for (const oldest of this.dismissed.keys()) {
      if (this.dismissed.size <= CLEARED_LIMIT) break;
      this.dismissed.delete(oldest);
    }
  }

  reset() {
    this.rings = blankRings();
    this.previous = [];
    this.sequence = 0;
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
      const legacy = (same: (old: Turn) => boolean) =>
        previous.findIndex((old, i) => i >= from && !old.row.turnId && same(old));
      let index = row.turnId
        ? previous.findIndex((old) => old.row.turnId === row.turnId)
        : legacy((old) => old.row.text === row.text);
      // Cleared legacy speech is still the same turn after new punctuation.
      if (index < 0 && !row.turnId)
        index = legacy(
          (old) => old.cleared !== undefined && clearedKey(old.row) === clearedKey(row),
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
    const rings = Object.values(this.rings);
    for (const old of previous)
      if (!retained.includes(old)) for (const ring of rings) ring.forget(old.id);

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
        const replay = !old || old.replay || old.row.turnId !== row.turnId;
        if (stale(row.text, cleared, replay)) {
          // Remember a new ID too: the next reconnect replays that one.
          const shorter = words(row.text).length < words(cleared).length;
          this.dismiss(clearedKey(row), shorter ? cleared : row.text);
          return { id, row, cleared, replay };
        }
        if (old && old.row.turnId === row.turnId) this.dismissed.delete(clearedKey(old.row));
        this.dismissed.delete(clearedKey(row));
      }
      if (old) {
        const changed = old.row.text !== row.text || old.row.isFinal !== row.isFinal;
        // New words revive the cleared tail, even with its successors already here.
        const revived = cleared !== undefined && i + 1 >= firstNew;
        for (const ring of rings) {
          if (revived) ring.update(row, id, true);
          else if (changed && ring.isTail(id)) {
            if (!old.row.isFinal && i + 1 < current.length && i + 1 >= firstNew) {
              ring.shareTail(id, current.slice(i + 1));
            }
            ring.update(row, id, true);
          } else ring.correct(id, old.row, row);
        }
      } else if (i >= firstNew) {
        // A restored/inserted historical turn must not consume a live slot.
        for (const ring of rings) ring.update(row, id, true);
      }
      return { id, row };
    });
    return this.render(settings);
  }

  render(settings: Preferences): string {
    return this.rings[settings.layout].render((line, id) => {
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
