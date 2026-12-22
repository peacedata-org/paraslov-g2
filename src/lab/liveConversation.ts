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

type Turn = { row: Caption; id: number; cleared?: string };

const speaker = (row: Caption) => row.speaker?.id || row.speakerName;

const CLEARED_LIMIT = 100;
const NUMBERS = "ноль один два три четыре пять шесть семь восемь девять десять".split(" ");
const NUMBER_WORD = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${NUMBERS.join("|")})(?![\\p{L}\\p{N}])`,
  "gu",
);
// The words without the recognizer's styling: case, ё, hyphens inside a word,
// sentence punctuation and digits up to ten. Anything that may change the meaning
// stays: word boundaries and order, signs, %, separators inside a number.
export const canonical = (text: string) =>
  text
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .replace(/(?<=\p{L})[-‐‑–](?=\p{L})/gu, "")
    .replace(NUMBER_WORD, (word) => String(NUMBERS.indexOf(word)))
    .replace(/[!?;…"'’«»“”„()[\]{}]|[.,:](?!\p{N})|(?<=\p{L})(?:[.,:]|—(?=\p{L}))/gu, " ")
    // A spaced dash before a word is punctuation; before anything else it may be a minus.
    .replace(/(?<=^|\s)[-–—](?=\s+\p{L}|\s*$)/gu, " ")
    .split(/\s+/u)
    .filter(Boolean)
    .join(" ");

// Only a full repeat is provably cleared speech. A reused or replaced ID can carry
// new speech, so any other difference is shown, even a recognizer's correction.
function stale(text: string, cleared: string) {
  const now = canonical(text);
  return !now || now === canonical(cleared);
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
  // Nothing seen since reset(): a row before a cleared anchor is not known history.
  private reconnected = false;
  // Cleared turn IDs. Survives reset(): after a reconnect Android replays them.
  private dismissed = new Map<string, string>();

  clear() {
    // Keep the snapshot anchors, not the old screen. A heartbeat must not
    // bring the cleared conversation back; a new turn starts at slot one.
    for (const turn of this.previous) {
      turn.cleared = turn.row.text;
      if (turn.row.turnId) this.dismiss(turn.row.turnId, turn.row.text);
    }
    this.rings = blankRings();
  }

  /** Whether these rows or settings hide a turn that is on screen. */
  revokes(rows: Caption[], settings: Preferences): boolean {
    const hidden = (row: Caption) => row.muted || (!settings.self && ownSpeech(row));
    const shown = rows.filter((row) => !hidden(row));
    return this.previous.some(({ row, cleared }) => {
      if (cleared !== undefined) return false;
      if (!settings.self && ownSpeech(row)) return true;
      const same = (other: Caption) =>
        row.turnId
          ? other.turnId === row.turnId
          : !other.turnId && canonical(other.text) === canonical(row.text);
      // A muted voice may come back under new IDs or with more words.
      return (
        !shown.some(same) &&
        rows.some(
          (other) => hidden(other) && (same(other) || speaker(visible(other)) === speaker(row)),
        )
      );
    });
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
    // Without IDs only cleared turns, in their order, can recognize a replay.
    this.previous = this.previous.filter((turn) => turn.cleared !== undefined && !turn.row.turnId);
    this.speakerNumbers.clear();
    this.reconnected = true;
  }

  update(rows: Caption[], settings: Preferences = defaults): string {
    const current = rows
      .filter((row) => !row.muted && row.text.trim() && (settings.self || !ownSpeech(row)))
      .map(visible);
    if (!current.length) {
      this.reset();
      return "";
    }
    const { previous, reconnected } = this;
    this.reconnected = false;
    const tail = previous.at(-1);
    // Match retained turns in order even when Android drops the oldest one.
    // Never use the array index as the ring position or replay the prefix.
    let from = 0;
    let firstNew = 0;
    const retained = current.map((row, position) => {
      const legacy = (same: (old: Turn) => boolean) =>
        previous.findIndex((old, i) => i >= from && !old.row.turnId && same(old));
      const words = canonical(row.text);
      // Cleared legacy speech is still the same turn after new punctuation, so
      // its repeats pair up in order rather than by the exact text.
      let index = row.turnId
        ? previous.findIndex((old) => old.row.turnId === row.turnId)
        : legacy(
            (old) =>
              old.row.text === row.text ||
              (old.cleared !== undefined && canonical(old.row.text) === words),
          );
      // A cleared partial may have grown; its old words further on are a new reply.
      if (index < 0 && !row.turnId)
        index = legacy(
          (old) =>
            old.cleared !== undefined &&
            !old.row.isFinal &&
            words.startsWith(canonical(old.row.text) + " "),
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
      const cleared = old ? old.cleared : row.turnId && this.dismissed.get(row.turnId);
      if (cleared !== undefined) {
        if (stale(row.text, cleared)) {
          // Remember a new ID too: the next reconnect replays that one.
          if (row.turnId) this.dismiss(row.turnId, canonical(row.text) ? row.text : cleared);
          return { id, row, cleared };
        }
        if (row.turnId) this.dismissed.delete(row.turnId);
      }
      if (old) {
        const changed = old.row.text !== row.text || old.row.isFinal !== row.isFinal;
        for (const ring of rings) {
          // New words revive a cleared turn wherever it stands: with overlapping
          // speech it can finish after a later turn is already final.
          if (cleared !== undefined) {
            // It must not take the cursor from a later turn already on screen.
            if (retained.slice(i + 1).some((later) => later && ring.isTail(later.id)))
              ring.insertBeforeTail(row, id);
            else ring.update(row, id, true);
          } else if (changed && ring.isTail(id)) {
            if (!old.row.isFinal && i + 1 < current.length && i + 1 >= firstNew) {
              ring.shareTail(id, current.slice(i + 1));
            }
            ring.update(row, id, true);
          } else ring.correct(id, old.row, row);
        }
      } else if (reconnected || i >= firstNew) {
        // A restored/inserted historical turn must not consume a live slot.
        for (const ring of rings) ring.update(row, id, true);
      }
      return { id, row };
    });
    return this.render(settings);
  }

  /** Turns that still show words in this layout; pushed-out and blank reserved rows do not count. */
  onScreen(settings: Preferences): Caption[] {
    const ids = new Set<number>();
    this.rings[settings.layout].render((line, id) => {
      if (line) ids.add(id);
      return line;
    });
    return this.previous.filter((turn) => ids.has(turn.id)).map((turn) => turn.row);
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
