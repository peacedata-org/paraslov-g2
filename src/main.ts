import {
  CreateStartUpPageContainer,
  OsEventTypeList,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
  type EvenAppBridge,
} from "@evenrealities/even_hub_sdk";

type CaptionRow = {
  turnId: string;
  speakerName?: string | null;
  speaker?: { id?: string | null } | null;
  text: string;
  isFinal?: boolean;
};

type CaptionSnapshot = {
  version: number;
  captions: CaptionRow[];
};

type Slot = {
  speakerKey: string | null;
  tag: string;
  turns: Map<string, string>;
  scrolledOff: number;
  lastActiveAt: number;
};

const WS_URL = new URLSearchParams(location.search).get("ws") ?? "ws://127.0.0.1:17834";
const LANE_COUNT = 3;
const STALE_MS = 30_000;
const MAX_LINE_CHARS = 44;
const MIN_UPGRADE_MS = 200;

const laneTagEls = Array.from(document.querySelectorAll<HTMLElement>(".lane-tag"));
const laneTxtEls = Array.from(document.querySelectorAll<HTMLElement>(".lane-txt"));
const statusEl = document.querySelector<HTMLElement>("output")!;

const slots: Slot[] = Array.from({ length: LANE_COUNT }, () => ({
  speakerKey: null,
  tag: "",
  turns: new Map(),
  scrolledOff: 0,
  lastActiveAt: 0,
}));

const knownTurns = new Map<string, { speakerKey: string; text: string }>();
let lastActiveSpeakerKey: string | null = null;
let latestTurnId: string | null = null;

let bridge: EvenAppBridge | null = null;
const lastSent = new Map<number, string>();
let flushTimer: number | null = null;
let flushing = false;
let dirty = false;

function shortTag(name?: string | null): string {
  const clean = (name ?? "").trim();
  if (!clean) return "С?";
  const guestMatch = /^Собеседник\s+(\d+)$/i.exec(clean);
  if (guestMatch) return `С${guestMatch[1]}`.slice(0, 4);
  if (/^Собеседник$/i.test(clean)) return "С?";
  return clean.slice(0, 4);
}

function wrapLines(segments: string[], isStreaming: boolean): string[] {
  const lines: string[] = [];
  const halfLine = Math.floor(MAX_LINE_CHARS / 2);
  for (let s = 0; s < segments.length; s++) {
    const raw = segments[s];
    const endsWithSpace = /\s$/.test(raw);
    const words = raw.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    const isLastSeg = s === segments.length - 1;
    let cur = "";
    for (let wi = 0; wi < words.length; wi++) {
      const w = words[wi];
      const isTrailingPartial =
        isStreaming &&
        isLastSeg &&
        wi === words.length - 1 &&
        !endsWithSpace &&
        !/[.!?]["»”)]*$/.test(w);
      // Near the right edge of a line, hold an unfinished partial word until it finishes
      // so it lands on its final line once (never jumps down, never jumps up).
      if (
        isTrailingPartial &&
        cur.length >= MAX_LINE_CHARS - 8 &&
        cur.length + 1 + w.length <= MAX_LINE_CHARS
      ) {
        break;
      }
      if (!cur) {
        cur = w.length <= MAX_LINE_CHARS ? w : w.slice(0, MAX_LINE_CHARS);
      } else if (cur.length + 1 + w.length <= MAX_LINE_CHARS) {
        cur += " " + w;
      } else {
        lines.push(cur);
        cur = w.length <= MAX_LINE_CHARS ? w : w.slice(0, MAX_LINE_CHARS);
      }
      // Close the line once it is visually full (leaving no tiny sliver for 1-3 char words)
      // or after a full stop once the line is at least half full.
      if (cur.length >= MAX_LINE_CHARS - 4 || (/[.!?]["»”)]*$/.test(w) && cur.length >= halfLine)) {
        lines.push(cur);
        cur = "";
      }
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

function findOrAllocateSlot(speakerKey: string, tag: string, now: number): Slot {
  // 1. Keep speaker in their existing slot if already assigned.
  const existing = slots.find((s) => s.speakerKey === speakerKey);
  if (existing) {
    existing.tag = tag;
    return existing;
  }
  // 2. Prefer first empty slot (top to bottom).
  const empty = slots.find((s) => s.speakerKey === null);
  if (empty) {
    empty.speakerKey = speakerKey;
    empty.tag = tag;
    empty.turns.clear();
    empty.scrolledOff = 0;
    empty.lastActiveAt = now;
    return empty;
  }
  // 3. Otherwise evict the speaker who spoke longest ago (LRU).
  let oldest = slots[0];
  for (let i = 1; i < slots.length; i++) {
    if (slots[i].lastActiveAt < oldest.lastActiveAt) oldest = slots[i];
  }
  oldest.speakerKey = speakerKey;
  oldest.tag = tag;
  oldest.turns.clear();
  oldest.scrolledOff = 0;
  oldest.lastActiveAt = now;
  return oldest;
}

function clearSlot(slot: Slot): void {
  slot.speakerKey = null;
  slot.tag = "";
  slot.turns.clear();
  slot.scrolledOff = 0;
  slot.lastActiveAt = 0;
}

function applySnapshot(rows: CaptionRow[]): void {
  const now = Date.now();
  const activeIds = new Set(rows.map((r) => r.turnId));

  // Only treat the latest in-progress turn as retracted if it disappears;
  // older turns aging out of the server's 6-turn ring must never alter older speaker lanes.
  if (latestTurnId !== null && !activeIds.has(latestTurnId)) {
    const prev = knownTurns.get(latestTurnId);
    knownTurns.delete(latestTurnId);
    if (prev) {
      const slot = slots.find((s) => s.speakerKey === prev.speakerKey);
      if (slot) {
        slot.turns.delete(latestTurnId);
        if (slot.turns.size === 0) clearSlot(slot);
      }
    }
    latestTurnId = rows.length > 0 ? rows[rows.length - 1].turnId : null;
  }

  for (const row of rows) {
    const text = row.text.trim();
    if (!text) continue;
    const speakerKey = row.speaker?.id || row.speakerName || "unknown";
    const tag = shortTag(row.speakerName);
    const prev = knownTurns.get(row.turnId);

    // Only touch slots if this turn is new, changed text, or was relabeled to another speaker.
    if (prev && prev.speakerKey === speakerKey && prev.text === text) continue;

    if (prev && prev.speakerKey !== speakerKey) {
      const oldSlot = slots.find((s) => s.speakerKey === prev.speakerKey);
      if (oldSlot) {
        oldSlot.turns.delete(row.turnId);
        if (oldSlot.turns.size === 0) clearSlot(oldSlot);
      }
    }

    const slot = findOrAllocateSlot(speakerKey, tag, now);
    const speakerChanged = lastActiveSpeakerKey !== null && lastActiveSpeakerKey !== speakerKey;
    const isNewTurn = !slot.turns.has(row.turnId);
    // Prefix with a newline sentinel when returning to this speaker after another speaker talked.
    const stored =
      isNewTurn && speakerChanged && slot.turns.size > 0
        ? `\n${text}`
        : prev && slot.turns.get(row.turnId)?.startsWith("\n")
          ? `\n${text}`
          : text;
    slot.turns.set(row.turnId, stored);
    slot.lastActiveAt = now;
    lastActiveSpeakerKey = speakerKey;
    latestTurnId = row.turnId;
    knownTurns.set(row.turnId, { speakerKey, text });
  }

  renderAndSchedulePush();
}

function expireStaleSlots(): void {
  const now = Date.now();
  let changed = false;
  for (const slot of slots) {
    if (slot.speakerKey !== null && now - slot.lastActiveAt >= STALE_MS) {
      clearSlot(slot);
      changed = true;
    }
  }
  if (changed) renderAndSchedulePush();
}

function slotDisplay(i: number): { tag: string; text: string } {
  const s = slots[i];
  if (s.speakerKey === null || s.turns.size === 0) {
    return { tag: "", text: "" };
  }
  // Merge consecutive same-speaker turns, but force a new line whenever a speaker change occurred.
  const segments: string[] = [];
  for (const val of s.turns.values()) {
    if (val.startsWith("\n") || segments.length === 0) {
      segments.push(val.trim());
    } else {
      segments[segments.length - 1] += " " + val.trim();
    }
  }
  const isStreaming = s.speakerKey === lastActiveSpeakerKey;
  const lines = wrapLines(segments, isStreaming);
  // Once a line has scrolled off the top, never resurrect it if a trailing turn is relabeled/retracted.
  if (lines.length - 2 > s.scrolledOff) {
    s.scrolledOff = lines.length - 2;
  }
  const visible = lines.slice(s.scrolledOff).slice(-2);
  return { tag: s.tag, text: visible.join("\n") };
}

function renderAndSchedulePush(): void {
  const allEmpty = slots.every((s) => s.speakerKey === null || s.turns.size === 0);
  for (let i = 0; i < LANE_COUNT; i++) {
    const { tag, text } = slotDisplay(i);
    if (laneTagEls[i]) laneTagEls[i].textContent = tag;
    if (laneTxtEls[i]) laneTxtEls[i].textContent = i === 0 && allEmpty ? "Ожидание речи…" : text;
  }
  if (!bridge) return;
  dirty = true;
  if (flushTimer === null && !flushing) {
    flushTimer = window.setTimeout(() => {
      flushTimer = null;
      void flushToGlasses();
    }, MIN_UPGRADE_MS);
  }
}

async function flushToGlasses(): Promise<void> {
  if (!bridge || flushing || !dirty) return;
  flushing = true;
  try {
    while (dirty && bridge) {
      dirty = false;
      const allEmpty = slots.every((s) => s.speakerKey === null || s.turns.size === 0);
      for (let i = 0; i < LANE_COUNT; i++) {
        const { tag, text } = slotDisplay(i);
        const displayText = i === 0 && allEmpty ? "Ожидание речи…" : text;
        const tagId = i * 2 + 1;
        const txtId = i * 2 + 2;

        if (lastSent.get(tagId) !== tag) {
          await bridge.textContainerUpgrade(
            new TextContainerUpgrade({
              containerID: tagId,
              containerName: `tag${i}`,
              contentOffset: 0,
              contentLength: tag.length,
              content: tag,
            }),
          );
          lastSent.set(tagId, tag);
        }
        if (lastSent.get(txtId) !== displayText) {
          await bridge.textContainerUpgrade(
            new TextContainerUpgrade({
              containerID: txtId,
              containerName: `txt${i}`,
              contentOffset: 0,
              contentLength: displayText.length,
              content: displayText,
            }),
          );
          lastSent.set(txtId, displayText);
        }
      }
    }
  } finally {
    flushing = false;
    if (dirty && flushTimer === null) {
      flushTimer = window.setTimeout(() => {
        flushTimer = null;
        void flushToGlasses();
      }, MIN_UPGRADE_MS);
    }
  }
}

function connectCaptions(): void {
  const ws = new WebSocket(WS_URL);
  ws.addEventListener("open", () => {
    statusEl.textContent = `Connected to ${WS_URL}`;
  });
  ws.addEventListener("message", (event) => {
    try {
      const data = JSON.parse(String(event.data)) as CaptionSnapshot;
      if (Array.isArray(data.captions)) {
        applySnapshot(data.captions);
      }
    } catch {
      // Ignore malformed frames
    }
  });
  ws.addEventListener("close", () => {
    statusEl.textContent = `Waiting for ${WS_URL}…`;
    window.setTimeout(connectCaptions, 1500);
  });
  ws.addEventListener("error", () => {
    ws.close();
  });
}

async function initGlasses(): Promise<void> {
  const b = await waitForEvenAppBridge();
  const textObject: TextContainerProperty[] = [];
  for (let i = 0; i < LANE_COUNT; i++) {
    const y = 12 + i * 90;
    const tagId = i * 2 + 1;
    const txtId = i * 2 + 2;
    const initialTxt = i === 0 ? "Ожидание речи…" : "";
    textObject.push(
      new TextContainerProperty({
        containerID: tagId,
        containerName: `tag${i}`,
        xPosition: 6,
        yPosition: y,
        width: 52,
        height: 82,
        content: "",
        isEventCapture: 0,
      }),
      new TextContainerProperty({
        containerID: txtId,
        containerName: `txt${i}`,
        xPosition: 62,
        yPosition: y,
        width: 508,
        height: 82,
        content: initialTxt,
        isEventCapture: i === 0 ? 1 : 0,
      }),
    );
    lastSent.set(tagId, "");
    lastSent.set(txtId, initialTxt);
  }

  const result = await b.createStartUpPageContainer(
    new CreateStartUpPageContainer({
      containerTotalNum: LANE_COUNT * 2,
      textObject,
    }),
  );
  if (result !== StartUpPageCreateResult.success) {
    statusEl.textContent = `Even Hub rejected the page (code ${result}).`;
    return;
  }
  bridge = b;
  b.onEvenHubEvent(({ textEvent, sysEvent }) => {
    if ((textEvent?.eventType ?? sysEvent?.eventType) === OsEventTypeList.DOUBLE_CLICK_EVENT) {
      void b.shutDownPageContainer(0);
    }
  });
  renderAndSchedulePush();
}

window.setInterval(expireStaleSlots, 1000);
connectCaptions();
initGlasses().catch(() => {
  statusEl.textContent = `Browser preview mode (${WS_URL}). Open in Even Hub Simulator for glasses display.`;
});
