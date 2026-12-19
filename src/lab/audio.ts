import {
  AudioInputSource,
  AudioSpeakerRole,
  type AudioEvent,
  type EvenAppBridge,
} from "@evenrealities/even_hub_sdk";
import { LABELS, type Recorder } from "./recorder";

// One window of S16LE mono PCM. Only numbers, never a buffer or a recording.
export class AudioWindow {
  frames = 0;
  bytes = 0;
  peak = 0;
  energy = 0;
  roles = { self: 0, other: 0, unknown: 0 };
  direction: number | null = null;
  tags = new Map<string, number>();

  add(frame: AudioEvent) {
    const pcm = frame.audioPcm;
    if (!pcm.length || pcm.length % 2) return;
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    this.frames++;
    this.bytes += pcm.length;
    this.roles[frame.speakerRole]++;
    const tag = String(frame.direction ?? "нет");
    this.tags.set(tag, (this.tags.get(tag) ?? 0) + 1);
    let peak = 0;
    for (let i = 0; i < pcm.length; i += 2) {
      const sample = view.getInt16(i, true) / 32768;
      peak = Math.max(peak, Math.abs(sample));
      this.energy += sample * sample;
    }
    if (peak > this.peak) {
      this.peak = peak;
      this.direction = frame.direction;
    }
  }

  describe(ms: number) {
    if (!this.bytes) return "Нет аудиоданных";
    const db = (level: number) => (level === 0 ? "−∞" : String(Math.round(20 * Math.log10(level))));
    const rms = Math.sqrt(this.energy / (this.bytes / 2));
    const role =
      this.roles[AudioSpeakerRole.Self] > this.frames / 2
        ? "я"
        : this.roles[AudioSpeakerRole.Other] > this.frames / 2
          ? "другой"
          : "неясно";
    return [
      `RMS ${db(rms)}   пик ${db(this.peak)} dBFS`,
      `Роль: ${role}`,
      `Направление: ${this.direction ?? "нет"} (raw)`,
      `Теги: ${[...this.tags].map(([k, n]) => `${k}×${n}`).join(" ")}`,
      `${Math.round((this.frames * 1000) / ms)} пак/с   ${(this.bytes / ms).toFixed(1)} кБ/с`,
    ].join("\n");
  }
}

// Input must be opened by a separate tap, never by entering the menu or resuming.
export function microphone(
  bridge: Pick<EvenAppBridge, "audioControl">,
  source: AudioInputSource,
  show: (text: string) => void,
  record?: (name: string) => Recorder,
  options?: {
    onFrame: (frame: AudioEvent) => void;
    render: (now: number) => string;
    reset: () => void;
    cleanupOnFailure?: boolean;
  },
) {
  const name = source === AudioInputSource.Glasses ? "Очки" : "Телефон";
  let phase: "off" | "starting" | "on" | "stopping" | "retry" = "off";
  let timer: ReturnType<typeof setInterval> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let window = new AudioWindow();
  let started = 0;
  let last = 0;
  let opening: Promise<boolean> | undefined;
  let stopping: Promise<boolean> | undefined;
  let recorder: Recorder | undefined;
  let label = 0;

  function stop(): Promise<boolean> {
    if (phase === "off") return Promise.resolve(true);
    if (stopping) return stopping;
    phase = "stopping";
    clearInterval(timer);
    clearTimeout(timeout);
    window = new AudioWindow();
    options?.reset();
    recorder?.close();
    recorder = undefined;
    // Close immediately, and once more if a pending permission grant succeeds late.
    const pending = opening;
    stopping = bridge
      .audioControl(false)
      .catch(() => false)
      .then(async (closed) => {
        if (!pending) return closed;
        const opened = await pending;
        if (!opened && !options?.cleanupOnFailure) return closed;
        return bridge.audioControl(false).catch(() => false);
      })
      .then((ok) => {
        phase = ok ? "off" : "retry";
        stopping = undefined;
        show(
          ok
            ? `${name} · выключено\nТап: начать заново`
            : "Не удалось отключить!\nТап: повторить стоп",
        );
        return ok;
      });
    return stopping;
  }

  async function toggle() {
    if (phase !== "off") return stop();
    phase = "starting";
    show(`${name} · запуск…\nТап: отменить`);
    timeout = setTimeout(() => void stop(), record ? 900_000 : options ? 180_000 : 60_000);
    opening = bridge.audioControl(true, source).catch(() => false);
    const ok = await opening;
    opening = undefined;
    if (phase !== "starting") return;
    if (!ok) {
      if (options?.cleanupOnFailure) {
        const closed = await stop();
        if (!closed) return;
      } else {
        clearTimeout(timeout);
        phase = "off";
      }
      show(`${name} · нет доступа\nПроверь разрешения Even\nТап: повторить`);
      return;
    }
    phase = "on";
    recorder = record?.(name);
    started = last = performance.now();
    timer = setInterval(
      () => {
        const now = performance.now();
        const data = window.describe(now - last);
        const extra = record
          ? `\nМетка: ${LABELS[label]} (свайп)\n${recorder?.status() ?? ""}`
          : "";
        show(
          options
            ? options.render(now)
            : `${name} · ${Math.floor((now - started) / 1000)} с\n${data}${extra}\nТап: стоп`,
        );
        last = now;
        window = new AudioWindow();
      },
      options ? 250 : 500,
    );
  }

  return {
    toggle,
    stop,
    feed(frame: AudioEvent) {
      if (phase !== "on" || frame.source !== source) return;
      window.add(frame);
      options?.onFrame(frame);
      recorder?.send(frame, LABELS[label]);
    },
    relabel(step: number) {
      label = (label + step + LABELS.length) % LABELS.length;
    },
  };
}
