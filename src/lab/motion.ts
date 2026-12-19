// P100 is the fastest documented protocol pacing code; its actual rate is not specified.
const TILT_TAU_MS = 300;
const MOVING_DEG_PER_SEC = 25;
const MOVING_HOLD_MS = 500;
const WALK_WINDOW_MS = 2500;
const WALK_MIN_MS = 2000;
const WALK_VARIANCE = 0.0004; // g²
const WALK_MIN_HZ = 1.5;
const WALK_MAX_HZ = 2.5;
const RHYTHM_MIN_SAMPLE_HZ = 6;
const STALE_MS = 1000;

export type MotionState = "still" | "moving" | "walking";
export type MotionReading = {
  state: MotionState;
  roll: number;
  pitch: number;
  weight: number;
  extraMarginDb: number;
  available: boolean;
};
export function motionWeight(state: MotionState, roll: number): number {
  const motion = state === "moving" ? 0.5 : state === "walking" ? 0.6 : 1;
  const tilt = 1 - 0.6 * Math.min(1, Math.max(0, (Math.abs(roll) - 10) / 30));
  return motion * tilt;
}

export class MotionTracker {
  private filtered: { x: number; y: number; z: number } | undefined;
  private last = -Infinity;
  private movingAt = -Infinity;
  private samples: { at: number; magnitude: number }[] = [];
  private roll = 0;
  private pitch = 0;

  add(value: { x: number; y: number; z: number }, at: number): void {
    if (![value.x, value.y, value.z, at].every(Number.isFinite) || at <= this.last) return;
    const dt = at - this.last;
    if (!this.filtered || dt > STALE_MS) {
      this.filtered = { ...value };
      this.samples = [];
      this.movingAt = -Infinity;
    } else {
      const alpha = 1 - Math.exp(-dt / TILT_TAU_MS);
      for (const axis of ["x", "y", "z"] as const)
        this.filtered[axis] += alpha * (value[axis] - this.filtered[axis]);
    }
    const roll = (Math.atan2(this.filtered.y, this.filtered.z) * 180) / Math.PI;
    const pitch =
      (Math.atan2(this.filtered.x, Math.hypot(this.filtered.y, this.filtered.z)) * 180) / Math.PI;
    const angleDelta = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
    if (
      dt <= STALE_MS &&
      Math.max(angleDelta(roll, this.roll), angleDelta(pitch, this.pitch)) / (dt / 1000) >
        MOVING_DEG_PER_SEC
    )
      this.movingAt = at;
    this.roll = roll;
    this.pitch = pitch;
    this.last = at;
    this.samples.push({ at, magnitude: Math.hypot(value.x, value.y, value.z) });
    this.samples = this.samples.filter((sample) => at - sample.at <= WALK_WINDOW_MS);
  }

  reading(at: number): MotionReading {
    if (!this.filtered || at < this.last || at - this.last > STALE_MS)
      return { state: "still", roll: 0, pitch: 0, weight: 1, extraMarginDb: 0, available: false };
    const samples = this.samples;
    const duration = samples.length > 1 ? samples[samples.length - 1].at - samples[0].at : 0;
    const mean = samples.reduce((sum, s) => sum + s.magnitude, 0) / samples.length;
    const variance =
      samples.reduce((sum, s) => sum + (s.magnitude - mean) ** 2, 0) / samples.length;
    let crossings = 0;
    let previousSign = 0;
    for (const sample of samples) {
      const delta = sample.magnitude - mean;
      const sign = Math.abs(delta) < 1e-8 ? 0 : Math.sign(delta);
      if (sign && previousSign && sign !== previousSign) crossings++;
      if (sign) previousSign = sign;
    }
    const rate = ((samples.length - 1) * 1000) / duration;
    const frequency = (crossings * 500) / duration;
    // Below 6 Hz, step rhythms can alias: use sustained variance only, not a claimed rhythm.
    const walking =
      duration >= WALK_MIN_MS &&
      variance >= WALK_VARIANCE &&
      (rate < RHYTHM_MIN_SAMPLE_HZ || (frequency >= WALK_MIN_HZ && frequency <= WALK_MAX_HZ));
    const state: MotionState = walking
      ? "walking"
      : at - this.movingAt <= MOVING_HOLD_MS
        ? "moving"
        : "still";
    return {
      state,
      roll: this.roll,
      pitch: this.pitch,
      weight: motionWeight(state, this.roll),
      extraMarginDb: walking ? 4 : 0,
      available: true,
    };
  }
}
