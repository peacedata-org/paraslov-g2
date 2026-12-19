import { AudioSpeakerRole, type AudioEvent } from "@evenrealities/even_hub_sdk";

export type Sector = "left" | "center" | "right";
export type DirectionEstimate = {
  sector: Sector | "self" | "silence";
  angle: number | null;
  role: string;
  rms: number;
  confidence: number;
};

export function pcmRms(pcm: Uint8Array): number {
  if (!pcm.length || pcm.length % 2) return 0;
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let energy = 0;
  for (let i = 0; i < pcm.length; i += 2) {
    const sample = view.getInt16(i, true) / 32768;
    energy += sample * sample;
  }
  return Math.sqrt(energy / (pcm.length / 2));
}

// Positive angles point left. Front and back cannot be distinguished by the array.
export class DirectionTracker {
  private frames: { at: number; angle: number; weight: number }[] = [];
  private levels: { at: number; rms: number }[] = [];
  private sector: Sector | null = null;
  private candidate: Sector | null = null;
  private candidateSince = 0;
  private lastVoice = -Infinity;
  private lastSelf = -Infinity;
  private rms = 0;
  private role = "неясно";
  private floor = 0.002;

  add(frame: AudioEvent, at: number, motionWeight = 1, extraMarginDb = 0): void {
    const rms = pcmRms(frame.audioPcm);
    this.rms = rms;
    this.role =
      frame.speakerRole === AudioSpeakerRole.Self
        ? "я"
        : frame.speakerRole === AudioSpeakerRole.Other
          ? "другой"
          : "неясно";
    this.prune(at);
    this.levels.push({ at, rms });
    // The low percentile is robust to occasional speech; limit upward adaptation
    // so a session started during speech does not immediately suppress it.
    const sorted = this.levels.map((entry) => entry.rms).sort((a, b) => a - b);
    const low = sorted[Math.floor((sorted.length - 1) * 0.2)];
    this.floor += (low - this.floor) * (low < this.floor ? 0.05 : 0.002);
    const margin = Number.isFinite(extraMarginDb) ? Math.max(0, extraMarginDb) : 0;
    if (rms < Math.max(0.012, this.floor * Math.sqrt(10)) * 10 ** (margin / 20)) return;
    if (at - this.lastVoice > 700) {
      this.sector = null;
      this.candidate = null;
      this.frames = [];
    }
    this.lastVoice = at;
    if (frame.speakerRole === AudioSpeakerRole.Self) {
      this.lastSelf = at;
      return;
    }
    if (
      typeof frame.direction !== "number" ||
      !Number.isFinite(frame.direction) ||
      Math.abs(frame.direction) > 90
    )
      return;
    const weight = Number.isFinite(motionWeight) ? Math.max(0, Math.min(1, motionWeight)) : 1;
    this.frames.push({ at, angle: frame.direction, weight: rms * weight });
    const shares = this.shares();
    const threshold = this.sector === "left" || this.sector === "right" ? 0.35 : 0.5;
    const left = shares.left >= (this.sector === "left" ? threshold : 0.5);
    const right = shares.right >= (this.sector === "right" ? threshold : 0.5);
    const next: Sector =
      left && (!right || shares.left >= shares.right) ? "left" : right ? "right" : "center";
    if (next === this.sector) this.candidate = null;
    else {
      if (next !== this.candidate) {
        this.candidate = next;
        this.candidateSince = at;
      }
      if (this.sector === null || at - this.candidateSince >= 800) {
        this.sector = next;
        this.candidate = null;
      }
    }
  }

  estimate(at: number): DirectionEstimate {
    this.prune(at);
    if (at - this.lastVoice > 700)
      return { sector: "silence", angle: null, role: this.role, rms: this.rms, confidence: 0 };
    if (at - this.lastSelf < 250)
      return { sector: "self", angle: null, role: "я", rms: this.rms, confidence: 1 };
    if (this.lastSelf === this.lastVoice)
      return { sector: "silence", angle: null, role: this.role, rms: this.rms, confidence: 0 };
    const shares = this.shares();
    const total = this.frames.reduce((sum, f) => sum + f.weight, 0);
    const angle = total
      ? Math.round(this.frames.reduce((sum, f) => sum + f.angle * f.weight, 0) / total)
      : null;
    const sector = angle === null ? (this.sector ?? "silence") : (this.sector ?? "center");
    return {
      sector,
      angle,
      role: this.role,
      rms: this.rms,
      confidence:
        sector === "left" || sector === "right" || sector === "center" ? shares[sector] : 0,
    };
  }
  private prune(at: number) {
    this.frames = this.frames.filter((frame) => at - frame.at <= 900);
    this.levels = this.levels.filter((level) => at - level.at <= 10000);
  }
  private shares(): Record<Sector, number> {
    const sums = { left: 0, right: 0, center: 0 };
    for (const f of this.frames)
      sums[f.angle >= 17 ? "left" : f.angle <= -17 ? "right" : "center"] += f.weight;
    const total = sums.left + sums.right + sums.center || 1;
    return { left: sums.left / total, right: sums.right / total, center: sums.center / total };
  }
}

export function formatDirection(estimate: DirectionEstimate): string {
  const { sector, confidence } = estimate;
  const main =
    sector === "left"
      ? "◀◀ слева"
      : sector === "right"
        ? "справа ▶▶"
        : sector === "center"
          ? "спереди"
          : sector === "self"
            ? "я говорю"
            : "тишина";
  const filled = Math.round(confidence * 10);
  return `${main}\nУверенность: [${"#".repeat(filled)}${"-".repeat(10 - filled)}]\nТап: стоп · Двойной тап: меню`;
}
