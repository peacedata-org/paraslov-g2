import {
  AudioInputSource,
  AudioSpeakerRole,
  CreateStartUpPageContainer,
  OsEventTypeList,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
  type AudioEvent,
  type EvenAppBridge,
} from "@evenrealities/even_hub_sdk";

type CaptionRow = {
  turnId: string;
  speakerName?: string | null;
  speaker?: { id?: string | null } | null;
  text: string;
  isFinal?: boolean;
  direction?: number | null;
};

type CaptionSnapshot = {
  version: number;
  captions: CaptionRow[];
};

type Slot = {
  speakerKey: string | null;
  tag: string;
  direction: number | null;
  turns: Map<string, string>;
  scrolledOff: number;
  lastActiveAt: number;
};

type DirectionLogRow = {
  seq: number;
  startSample: number;
  direction: number | null;
  role: string;
};

const WS_URL = new URLSearchParams(location.search).get("ws") ?? "ws://127.0.0.1:17834";
const LANE_COUNT = 3;
const STALE_MS = 30_000;
const MAX_LINE_CHARS = 44;
const MIN_UPGRADE_MS = 200;
const G2_FRAME_SAMPLES = 800; // 50 ms @ 16 kHz (matches G2Protocol.kt)
const G2_FRAME_BYTES = G2_FRAME_SAMPLES * 2;

const laneTagEls = Array.from(document.querySelectorAll<HTMLElement>(".lane-tag"));
const laneTxtEls = Array.from(document.querySelectorAll<HTMLElement>(".lane-txt"));
const statusEl = document.querySelector<HTMLElement>("output")!;
const recordBtn = document.querySelector<HTMLButtonElement>("#record-btn");
const saveBtn = document.querySelector<HTMLButtonElement>("#save-btn");

const slots: Slot[] = Array.from({ length: LANE_COUNT }, () => ({
  speakerKey: null,
  tag: "",
  direction: null,
  turns: new Map(),
  scrolledOff: 0,
  lastActiveAt: 0,
}));

const knownTurns = new Map<string, { speakerKey: string; text: string }>();
let lastActiveSpeakerKey: string | null = null;
let latestTurnId: string | null = null;

let bridge: EvenAppBridge | null = null;
let activeWs: WebSocket | null = null;
const lastSent = new Map<number, string>();
let flushTimer: number | null = null;
let flushing = false;
let dirty = false;

// G2 audio uplink + direction sidecar recorder state
let audioSeq = 0;
let audioStartSample = 0;
let pcmCarry = new Uint8Array(0);
let recording = false;
let recordedPcmChunks: Uint8Array<ArrayBuffer>[] = [];
let recordedDirections: DirectionLogRow[] = [];

function shortTag(name?: string | null): string {
  const clean = (name ?? "").trim();
  if (!clean) return "С?";
  const guestMatch = /^Собеседник\s+(\d+)$/i.exec(clean);
  if (guestMatch) return `С${guestMatch[1]}`.slice(0, 4);
  if (/^Собеседник$/i.test(clean)) return "С?";
  return clean.slice(0, 4);
}

/** Map G2 azimuth (-90 = far left, 0 = ahead, +90 = far right) to a clean directional arrow. */
function directionArrow(deg: number | null): string {
  if (deg === null || !Number.isFinite(deg)) return "";
  if (deg <= -50) return "←";
  if (deg <= -18) return "↖";
  if (deg < 18) return "↑";
  if (deg < 50) return "↗";
  return "→";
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
    empty.direction = null;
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
  oldest.direction = null;
  oldest.turns.clear();
  oldest.scrolledOff = 0;
  oldest.lastActiveAt = now;
  return oldest;
}

function clearSlot(slot: Slot): void {
  slot.speakerKey = null;
  slot.tag = "";
  slot.direction = null;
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
    const dir =
      typeof row.direction === "number" && row.direction >= -90 && row.direction <= 90
        ? row.direction
        : null;
    const prev = knownTurns.get(row.turnId);

    // Update direction even if text itself hasn't changed yet.
    if (prev && prev.speakerKey === speakerKey && prev.text === text) {
      if (dir !== null) {
        const slot = slots.find((s) => s.speakerKey === speakerKey);
        if (slot)
          slot.direction =
            slot.direction === null ? dir : Math.round(slot.direction * 0.6 + dir * 0.4);
      }
      continue;
    }

    if (prev && prev.speakerKey !== speakerKey) {
      const oldSlot = slots.find((s) => s.speakerKey === prev.speakerKey);
      if (oldSlot) {
        oldSlot.turns.delete(row.turnId);
        if (oldSlot.turns.size === 0) clearSlot(oldSlot);
      }
    }

    const slot = findOrAllocateSlot(speakerKey, tag, now);
    if (dir !== null) {
      slot.direction = slot.direction === null ? dir : Math.round(slot.direction * 0.6 + dir * 0.4);
    }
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
  const arrow = directionArrow(s.direction);
  const tagText = arrow ? `${s.tag}\n${arrow}` : s.tag;
  return { tag: tagText, text: visible.join("\n") };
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

/** Pack one 800-sample (50 ms) G2 audio frame matching G2Protocol.kt's 20-byte LE header + PCM. */
function packG2AudioFrame(
  pcmBytes: Uint8Array,
  seq: number,
  startSample: number,
  direction: number | null,
  role: AudioSpeakerRole,
): ArrayBuffer {
  const buf = new ArrayBuffer(20 + G2_FRAME_BYTES);
  const view = new DataView(buf);
  view.setUint8(0, 1); // version
  view.setUint8(1, 1); // audio frame
  view.setUint8(2, role === AudioSpeakerRole.Self ? 1 : role === AudioSpeakerRole.Other ? 2 : 0);
  view.setUint8(3, 0);
  view.setUint32(4, seq >>> 0, true);
  view.setBigInt64(8, BigInt(startSample), true);
  const clampedDir =
    direction !== null && direction >= -90 && direction <= 90 ? Math.round(direction) : -32768;
  view.setInt16(16, clampedDir, true);
  view.setInt16(18, G2_FRAME_SAMPLES, true);
  new Uint8Array(buf, 20).set(pcmBytes.subarray(0, G2_FRAME_BYTES));
  return buf;
}

function handleGlassesAudio(ev: AudioEvent): void {
  const incoming = ev.audioPcm;
  if (!incoming || incoming.length === 0) return;
  const merged = new Uint8Array(pcmCarry.length + incoming.length);
  merged.set(pcmCarry, 0);
  merged.set(incoming, pcmCarry.length);

  let offset = 0;
  while (offset + G2_FRAME_BYTES <= merged.length) {
    const slice = merged.slice(offset, offset + G2_FRAME_BYTES);
    const seq = audioSeq++;
    const startSample = audioStartSample;
    audioStartSample += G2_FRAME_SAMPLES;
    const dir =
      typeof ev.direction === "number" && ev.direction >= -90 && ev.direction <= 90
        ? Math.round(ev.direction)
        : null;

    if (activeWs && activeWs.readyState === WebSocket.OPEN) {
      activeWs.send(packG2AudioFrame(slice, seq, startSample, dir, ev.speakerRole));
    }
    if (recording) {
      recordedPcmChunks.push(slice);
      recordedDirections.push({
        seq,
        startSample,
        direction: dir,
        role: ev.speakerRole ?? AudioSpeakerRole.Unknown,
      });
    }
    offset += G2_FRAME_BYTES;
  }
  pcmCarry = merged.slice(offset);
}

function buildWavBlob(chunks: Uint8Array<ArrayBuffer>[]): Blob {
  const dataBytes = chunks.reduce((sum, c) => sum + c.length, 0);
  const header = new ArrayBuffer(44);
  const v = new DataView(header);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, 16000, true);
  v.setUint32(28, 32000, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  writeStr(36, "data");
  v.setUint32(40, dataBytes, true);
  return new Blob([header, ...chunks], { type: "audio/wav" });
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function initRecorderControls(): void {
  recordBtn?.addEventListener("click", () => {
    recording = !recording;
    if (recording) {
      recordedPcmChunks = [];
      recordedDirections = [];
      recordBtn.textContent = "Stop recording";
      if (saveBtn) saveBtn.disabled = true;
    } else {
      recordBtn.textContent = "Record WAV + direction";
      if (saveBtn) saveBtn.disabled = recordedDirections.length === 0;
    }
  });
  saveBtn?.addEventListener("click", () => {
    if (recordedDirections.length === 0) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    downloadBlob(buildWavBlob(recordedPcmChunks), `g2-${stamp}.wav`);
    const jsonl = recordedDirections.map((r) => JSON.stringify(r)).join("\n") + "\n";
    downloadBlob(
      new Blob([jsonl], { type: "application/x-ndjson" }),
      `g2-${stamp}.direction.jsonl`,
    );
  });
}

function connectCaptions(): void {
  const ws = new WebSocket(WS_URL);
  ws.addEventListener("open", () => {
    activeWs = ws;
    statusEl.textContent = `Connected to ${WS_URL}`;
    ws.send(JSON.stringify({ type: "start", mode: "conversation" }));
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
    if (activeWs === ws) activeWs = null;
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
  b.onEvenHubEvent(({ textEvent, sysEvent, audioEvent }) => {
    if (audioEvent) {
      handleGlassesAudio(audioEvent);
    }
    if ((textEvent?.eventType ?? sysEvent?.eventType) === OsEventTypeList.DOUBLE_CLICK_EVENT) {
      void b.audioControl(false);
      if (activeWs && activeWs.readyState === WebSocket.OPEN) {
        activeWs.send(JSON.stringify({ type: "stop" }));
      }
      void b.shutDownPageContainer(0);
    }
  });
  // Open glasses mic when running on real G2 hardware (ignored gracefully in simulator).
  void b.audioControl(true, AudioInputSource.Glasses).catch(() => {});
  renderAndSchedulePush();
}

initRecorderControls();
window.setInterval(expireStaleSlots, 1000);
connectCaptions();
initGlasses().catch(() => {
  statusEl.textContent = `Browser preview mode (${WS_URL}). Open in Even Hub Simulator for glasses display.`;
});
