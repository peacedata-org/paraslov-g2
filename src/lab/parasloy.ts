import {
  AudioInputSource,
  AudioSpeakerRole,
  DeviceConnectType,
  ImuReportPace,
  OsEventTypeList as Event,
  type AudioEvent,
  type EvenAppBridge,
  type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import { decodeEnvelope, nativeMeasure, NATIVE_COLS, type Caption } from "./captions";
import { brightnessAt, defaults, type Brightness, type Preferences } from "./preferences";
import { canonical, LiveConversation, ownSpeech, SLOT_COUNT } from "./liveConversation";
import { MotionTracker } from "./motion";

export const PARASLOY_URL = "ws://127.0.0.1:17834/";
const MAX_BUFFER = 1620 * 10;
// The host may refuse the microphone for a moment right after the glasses return.
const MIC_RETRY = [1000, 3000];
const MIC_ATTEMPTS = MIC_RETRY.length + 1;
// Frames arrive every 50 ms: this long without one means the open did not work.
const MIC_PROOF = 3000;
// Far more than one snapshot holds.
const HEARD_LIMIT = 200;
const speechKey = (row: Caption) => `${row.turnId ?? ""}\t${canonical(row.text)}`;

// Blank lines and a small indent centre status copy inside the existing native frame.
// This helper is never applied to the conversation slots.
export function standby(...lines: string[]) {
  const body = lines.map(
    (line) => " ".repeat(Math.max(0, Math.floor((NATIVE_COLS - nativeMeasure(line)) / 2))) + line,
  );
  return "\n".repeat(Math.floor((SLOT_COUNT - body.length) / 2)) + body.join("\n");
}
type Bridge = Pick<EvenAppBridge, "audioControl"> & Partial<Pick<EvenAppBridge, "imuControl">>;

export type ParasloyStatus = {
  connection: "inactive" | "connecting" | "connected" | "retry";
  retrySeconds: number;
  framesPerSecond: number;
  /** The glasses returned, but their microphone did not. */
  microphoneFailed?: boolean;
};
export const inactiveParasloyStatus = (): ParasloyStatus => ({
  connection: "inactive",
  retrySeconds: 0,
  framesPerSecond: 0,
});

export function audioFrame(frame: AudioEvent, seq: number, sample: number): ArrayBuffer | null {
  if (frame.audioPcm.length !== 1600) return null;
  const buffer = new ArrayBuffer(1620);
  const view = new DataView(buffer);
  view.setUint8(0, 1);
  view.setUint8(1, 1);
  view.setUint8(
    2,
    frame.speakerRole === AudioSpeakerRole.Self
      ? 1
      : frame.speakerRole === AudioSpeakerRole.Other
        ? 2
        : 0,
  );
  view.setUint32(4, seq, true);
  view.setBigUint64(8, BigInt(sample), true);
  const direction = frame.direction;
  view.setInt16(
    16,
    typeof direction === "number" && Number.isFinite(direction) && Math.abs(direction) <= 90
      ? Math.round(direction)
      : -32768,
    true,
  );
  view.setUint16(18, 800, true);
  new Uint8Array(buffer, 20).set(frame.audioPcm);
  return buffer;
}

export function openParasloy(
  bridge: Bridge,
  show: (text: string, brightness: Brightness) => void | Promise<void>,
  onStatus: (status: ParasloyStatus) => void = () => {},
  initial: Preferences = defaults,
  diagnostics?: { retries: number; displayErrors: number },
) {
  let settings = initial;
  let stopped = false;
  let lastWords = "";
  let changedAt = 0;
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 500;
  let seq = 0,
    sample = 0;
  let gap = false;
  let sentFrames = 0;
  let ack: number | undefined;
  let nextReport = 0;
  // Optional messages must not push the buffer past the limit at which audio frames are dropped.
  function sendIfFits(value: object) {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    const message = JSON.stringify(value);
    const bytes = new TextEncoder().encode(message).byteLength;
    if (socket.bufferedAmount + bytes > MAX_BUFFER) return false;
    socket.send(message);
    return true;
  }
  function report() {
    if (!diagnostics || ack === undefined || socket?.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    if (now < nextReport) return;
    try {
      const sent = sendIfFits({
        type: "diag",
        ack,
        frames: sentFrames,
        retries: diagnostics.retries,
        displayErrors: diagnostics.displayErrors,
        visible: document.visibilityState !== "hidden",
      });
      if (sent) nextReport = now + 10_000;
    } catch {
      // Optional telemetry must not interrupt rendering or drive reconnects.
    }
  }
  let lastSnapshot = 0,
    lastMessage = 0,
    connectingAt = 0;
  const conversation = new LiveConversation();
  let screen = "";
  let queued: Caption[] | undefined;
  let snapshot: Caption[] = [];
  let cleared = false;
  // Speech received so far, and what of it cannot prove a working backup microphone:
  // it preceded the glasses break, or a cleared screen since then. Both outlive
  // clearScreen(): Android replays old turns after a reconnect.
  const heard = new Set<string>();
  let beforeBreak = new Set<string>();
  function remember(rows: Caption[]) {
    for (const row of rows) {
      const key = speechKey(row);
      heard.delete(key);
      heard.add(key);
    }
    for (const oldest of heard) {
      if (heard.size <= HEARD_LIMIT) break;
      heard.delete(oldest);
    }
  }
  // The phone's microphone may still bring speech that the glasses never did.
  // Only words with a row on screen count: the layout may have pushed them out.
  const hasNewSpeech = () =>
    conversation
      .onScreen(settings)
      .some(
        (row) =>
          (settings.self || !ownSpeech(row)) &&
          canonical(row.text) &&
          !beforeBreak.has(speechKey(row)),
      );
  function clearScreen() {
    // Until the glasses microphone is back, whatever returns after this is a repeat.
    if (glassesLost || unproven) beforeBreak = new Set(heard);
    snapshot = [];
    cleared = false;
    queued = undefined;
    conversation.reset();
    screen = "";
    lastWords = "";
  }
  let connection: ParasloyStatus["connection"] = "connecting";
  let retryAt = 0;
  let connectedAt = 0;
  let lastFrameAt = 0;
  let frames: number[] = [];
  let lastStatus = "";
  function publish() {
    const now = Date.now();
    frames = frames.filter((time) => now - time < 1000);
    const next: ParasloyStatus = {
      connection,
      retrySeconds: connection === "retry" ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : 0,
      framesPerSecond: frames.length,
      ...(microphoneFailed && { microphoneFailed }),
    };
    const serialized = JSON.stringify(next);
    if (serialized !== lastStatus) {
      lastStatus = serialized;
      onStatus(next);
    }
  }
  let microphoneDenied = false;
  let microphoneFailed = false;
  let lastColor = 4;
  let painting = false;
  let paint = 0;
  let lastShown = "",
    lastDisplay = -Infinity;
  // The display holds captions, and resends them when the glasses return.
  let captionsShown = false;
  let displayTimer: ReturnType<typeof setTimeout> | undefined;
  const motion = new MotionTracker();
  let openingSettled = false;
  let opening = bridge.audioControl(true, AudioInputSource.Glasses).catch(() => false);
  let imuOpening = bridge.imuControl?.(true, ImuReportPace.P100).catch(() => false);
  const firstOpen = opening;
  void firstOpen.then((ok) => {
    if (opening === firstOpen) openingSettled = true;
    // After a lost link the refusal says nothing about the permission.
    if (!ok && !stopped && link === 0) {
      microphoneDenied = true;
      render();
    }
  });
  let glassesLost = false;
  // Each lost link starts a new generation and voids the recoveries of older ones.
  let link = 0;
  // The glasses returned, but no new PCM has proven their microphone yet.
  let unproven = false;
  let micTimer: ReturnType<typeof setTimeout> | undefined;

  // Only a lost glasses link reopens the microphone. Silence still arrives as
  // frames, and a stopped or paused conversation has no live client.
  function restoreMicrophone(generation: number, attempt: number) {
    const current = () => !stopped && unproven && generation === link;
    openingSettled = false;
    const next = opening.then(async (before) => {
      // The queue may have outlived this recovery.
      if (!current()) return before;
      const ok = await bridge.audioControl(true, AudioInputSource.Glasses).catch(() => false);
      if (current()) {
        if (ok) {
          microphoneDenied = false;
          render();
        }
        micTimer = setTimeout(
          () => {
            if (!current()) return;
            if (attempt + 1 < MIC_ATTEMPTS) restoreMicrophone(generation, attempt + 1);
            else {
              microphoneFailed = true;
              publish();
              render(true);
            }
          },
          (!ok && MIC_RETRY[attempt]) || MIC_PROOF,
        );
      }
      // stop() must close again if any of the opens succeeded.
      return before || ok;
    });
    opening = next;
    void next.then(() => {
      if (opening === next) openingSettled = true;
    });
  }

  // A clear or hidden words are urgent: they overtake the throttle and a slow repaint.
  function render(urgent = false) {
    if (stopped) return;
    const silent = () => settings.clear > 0 && Date.now() - changedAt >= settings.clear * 1000;
    // Cleared captions must leave the display before it can resend them.
    if (captionsShown && (screen ? silent() : !queued)) urgent = true;
    if (urgent) {
      clearTimeout(displayTimer);
      displayTimer = undefined;
    } else if (displayTimer || painting) return;
    const wait = urgent ? 0 : 250 - (Date.now() - lastDisplay);
    if (wait > 0) {
      displayTimer = setTimeout(() => {
        displayTimer = undefined;
        render();
      }, wait);
      return;
    }
    // Only advance the ring for a snapshot that can actually be painted.
    // A longer partial can be superseded during throttling or a slow SDK call.
    if (queued) {
      screen = conversation.update(queued, settings);
      if (screen) cleared = false;
      queued = undefined;
    }
    const now = Date.now();
    const silence = now - changedAt;
    if (screen && silent()) {
      conversation.clear();
      screen = "";
      cleared = true;
    }
    // Old captions must not hide that the glasses microphone is gone.
    const warn = microphoneFailed && !(screen && hasNewSpeech());
    const color = screen && !warn ? brightnessAt(settings, silence) : settings.brightness;
    let pending: string;
    if (warn) pending = standby("(T_T)", "Микрофон не вернулся", "Перезапустите плагин");
    else if (screen) pending = screen;
    else if (connection === "retry")
      pending = standby("(T_T)", "Нет соединения", "Откройте «Пара слов» на телефоне");
    else if (connection !== "connected") pending = standby("(o_o)", "Пара слов", "Подключение…");
    else if (microphoneDenied)
      pending = standby(
        "Нет доступа к микрофону",
        "Разрешите его в Even",
        "и откройте плагин снова",
      );
    else if (now - Math.max(connectedAt, lastFrameAt) > 3000)
      pending = standby("Пара слов", "нет звука с очков", "Проверьте подключение");
    else if (cleared) pending = " ";
    else if (!frames.length) pending = standby("(o_o)", "Подключаю микрофон…");
    else pending = standby("(^_^)", "Слушаю");
    if (pending === lastShown && lastColor === color) return;
    lastColor = color;
    lastShown = pending;
    lastDisplay = now;
    captionsShown = pending === screen;
    const sent = show(pending, color);
    const current = ++paint;
    painting = Boolean(sent);
    if (sent) {
      const ready = () => {
        if (current !== paint) return;
        painting = false;
        if (queued || !screen || !lastShown) render();
      };
      void sent.then(ready, ready);
    }
  }
  function send(value: object) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
  }
  function connect() {
    if (stopped) return;
    connection = "connecting";
    publish();
    render();
    let ws: WebSocket;
    try {
      ws = new WebSocket(PARASLOY_URL);
    } catch {
      schedule();
      return;
    }
    socket = ws;
    connectingAt = Date.now();
    ws.onopen = () => {
      if (stopped || socket !== ws) return;
      sentFrames = 0;
      ack = undefined;
      nextReport = 0;
      seq = 0;
      sample = 0;
      gap = true;
      lastMessage = Date.now();
      lastSnapshot = 0;
      connection = "connected";
      connectedAt = Date.now();
      publish();
      send({ type: "start", mode: "conversation" });
      render();
    };
    ws.onmessage = (event) => {
      if (stopped || socket !== ws) return;
      lastMessage = Date.now();
      const envelope = decodeEnvelope(event.data);
      if (!envelope) {
        // Never drop the link over one bad message: the next snapshot replaces it anyway.
        if (!isControlMessage(event.data)) console.warn("parasloy: bad snapshot");
        return;
      }
      const { captions: rows, diagId } = envelope;
      if (diagId !== undefined) {
        ack = diagId;
        report();
      }
      lastSnapshot = Date.now();
      delay = 500;
      const words = rows
        .filter((row) => !row.muted && (settings.self || !ownSpeech(row)))
        .map((row) => row.text.trim())
        .filter(Boolean)
        .join(" ");
      if (words !== lastWords) {
        lastWords = words;
        changedAt = lastSnapshot;
      }
      remember(rows);
      // Newly muted or hidden words must leave the display before it can resend them.
      const revoked = conversation.revokes(rows, settings);
      if (rows.some((row) => !row.muted && row.text.trim())) {
        if (!cleared || words) snapshot = queued = rows;
      } else clearScreen();
      render(revoked);
    };
    ws.onerror = () => ws.close();
    ws.onclose = () => {
      if (socket !== ws || stopped) return;
      socket = undefined;
      clearScreen();
      schedule();
    };
  }
  function schedule() {
    if (stopped || retry) return;
    const wait = delay;
    delay = Math.min(delay * 2, 8000);
    connection = "retry";
    retryAt = Date.now() + wait;
    publish();
    render();
    retry = setTimeout(() => {
      retry = undefined;
      if (diagnostics) diagnostics.retries = Math.min(0x7fffffff, diagnostics.retries + 1);
      connect();
    }, wait);
  }
  const tick = setInterval(() => {
    publish();
    render();
    if (socket?.readyState === 0 && Date.now() - connectingAt > 12000) socket.close();
    if (socket?.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    if (lastSnapshot && now - lastSnapshot > 5000) {
      lastSnapshot = 0;
      clearScreen();
      render();
    }
    if (now - lastMessage > 12000) {
      socket.close();
      return;
    }
    const reading = motion.reading(performance.now());
    try {
      sendIfFits({
        type: "head",
        sample,
        motion: reading.state ?? "still",
        roll: Number.isFinite(reading.roll) ? Math.round(reading.roll) : 0,
      });
    } catch {
      // This head report is lost; the next tick sends a fresh one.
    }
    report();
  }, 200);
  connect();
  return {
    configure(next: Preferences) {
      if (stopped) return;
      const revoked = conversation.revokes(snapshot, next);
      if (!cleared && next.self !== settings.self && snapshot.length) queued = snapshot;
      settings = next;
      screen = conversation.render(settings);
      lastShown = "";
      render(revoked);
    },
    clear() {
      if (stopped) return;
      if (queued) conversation.update(queued, settings);
      queued = undefined;
      conversation.clear();
      cleared = true;
      screen = "";
      render(true);
    },
    device(connectType: DeviceConnectType) {
      if (stopped) return;
      if (
        connectType === DeviceConnectType.Disconnected ||
        connectType === DeviceConnectType.ConnectionFailed
      ) {
        // A link that flaps before new PCM keeps the earlier boundary.
        if (!glassesLost && !unproven) beforeBreak = new Set(heard);
        glassesLost = true;
        gap = true;
        link++;
        unproven = false;
        microphoneFailed = false;
        clearTimeout(micTimer);
      } else if (connectType === DeviceConnectType.Connected && glassesLost) {
        glassesLost = false;
        unproven = true;
        restoreMicrophone(link, 0);
      }
    },
    handle(event: EvenHubEvent) {
      const imu = event.sysEvent?.imuData;
      if (
        event.sysEvent?.eventType === Event.IMU_DATA_REPORT &&
        imu &&
        typeof imu.x === "number" &&
        typeof imu.y === "number" &&
        typeof imu.z === "number"
      )
        motion.add({ x: imu.x, y: imu.y, z: imu.z }, performance.now());
      const frame = event.audioEvent;
      if (stopped || !frame || frame.source !== AudioInputSource.Glasses) return;
      const encoded = audioFrame(frame, seq, sample);
      // Only a whole frame counts as sound; a silent one is still sound.
      if (!encoded) {
        gap = true;
        return;
      }
      lastFrameAt = Date.now();
      microphoneDenied = false;
      microphoneFailed = false;
      frames.push(lastFrameAt);
      if (unproven) {
        unproven = false;
        clearTimeout(micTimer);
        const generation = link;
        // The IMU went down with the link; stop() closes it after this settles.
        imuOpening = imuOpening?.then((before) =>
          // The queue may have outlived this link or the conversation.
          stopped || generation !== link
            ? before
            : bridge.imuControl!(true, ImuReportPace.P100).catch(() => false),
        );
      }
      publish();
      if (socket?.readyState !== WebSocket.OPEN) return;
      // Advance the clock for every valid input, including dropped frames.
      seq = (seq + 1) >>> 0;
      sample += 800;
      if (socket.bufferedAmount > MAX_BUFFER) {
        gap = true;
        return;
      }
      if (gap) {
        send({ type: "gap" });
        gap = false;
      }
      socket.send(encoded);
      sentFrames = Math.min(0x7fffffff, sentFrames + 1);
    },
    async stop() {
      if (stopped) return bridge.audioControl(false).catch(() => false);
      stopped = true;
      clearScreen();
      lastShown = "";
      onStatus(inactiveParasloyStatus());
      clearInterval(tick);
      clearTimeout(retry);
      clearTimeout(displayTimer);
      clearTimeout(micTimer);
      send({ type: "stop" });
      socket?.close();
      socket = undefined;
      const pendingOpen = !openingSettled;
      const closed = await bridge.audioControl(false).catch(() => false);
      const opened = await opening;
      // Closing an already stopped microphone can return false. Only repeat
      // when a late open might have raced the first close, or it failed.
      const closedAfterOpen =
        opened && (pendingOpen || !closed)
          ? await bridge.audioControl(false).catch(() => false)
          : closed;
      if (imuOpening) {
        await imuOpening;
        await bridge.imuControl?.(false).catch(() => false);
      }
      return closedAfterOpen;
    },
  };
}

/** Valid JSON with a string `type` (heartbeat, gap, …) that isn't a snapshot: ignore, don't drop the link. */
export function isControlMessage(data: unknown): boolean {
  if (typeof data !== "string") return false;
  try {
    const value: unknown = JSON.parse(data);
    return (
      typeof value === "object" &&
      value !== null &&
      typeof (value as { type?: unknown }).type === "string"
    );
  } catch {
    return false;
  }
}
