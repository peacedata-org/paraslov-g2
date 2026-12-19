import { existsSync, readFileSync } from "node:fs";
import { AudioEvent, AudioSpeakerRole } from "@evenrealities/even_hub_sdk";
import { expect, test } from "vite-plus/test";
import { decodeSnapshot } from "./captions";
import { DirectionTracker, pcmRms } from "./direction";

const pcm = Uint8Array.from([0, 16, 0, 240]);
function frame(direction: number, speakerRole = AudioSpeakerRole.Other, audioPcm = pcm) {
  return new AudioEvent({ direction, speakerRole, audioPcm });
}

test("energy gate, weighted shares, hysteresis, self and silence", () => {
  const tracker = new DirectionTracker();
  expect(pcmRms(pcm)).toBeCloseTo(0.125);
  expect(pcmRms(new Uint8Array(3))).toBe(0);
  tracker.add(frame(49, AudioSpeakerRole.Other, new Uint8Array(20)), 0);
  expect(tracker.estimate(0).sector).toBe("silence");
  for (let t = 0; t < 300; t += 50) tracker.add(frame(37), t);
  expect(tracker.estimate(250)).toMatchObject({ sector: "left", angle: 37 });
  tracker.add(frame(-66), 300);
  expect(tracker.estimate(300).sector).toBe("left");
  for (let t = 350; t <= 2400; t += 50) tracker.add(frame(-66), t);
  expect(tracker.estimate(2400).sector).toBe("right");
  tracker.add(frame(0, AudioSpeakerRole.Self), 2450);
  expect(tracker.estimate(2450).sector).toBe("self");
  expect(tracker.estimate(2900).sector).toBe("silence");
});

test("adapts to a steady quiet fan and still detects louder voice", () => {
  const tracker = new DirectionTracker();
  const fan = Uint8Array.from([0x80, 0x01, 0x80, 0xfe]);
  for (let t = 0; t <= 12000; t += 50) tracker.add(frame(0, AudioSpeakerRole.Other, fan), t);
  expect(tracker.estimate(12000).sector).toBe("silence");
  tracker.add(frame(37), 12100);
  expect(tracker.estimate(12100).sector).toBe("left");
});

test("self-labelled room noise around -40 dBFS stays silent", () => {
  const tracker = new DirectionTracker();
  const noise = Uint8Array.from([0x40, 0x01, 0xc0, 0xfe]);
  for (let t = 0; t <= 12000; t += 50) {
    tracker.add(frame(0, AudioSpeakerRole.Self, noise), t);
    expect(tracker.estimate(t).sector).toBe("silence");
  }
  tracker.add(frame(0, AudioSpeakerRole.Self), 12100);
  expect(tracker.estimate(12100).sector).toBe("self");
});

test("motion weights votes and walking margin rejects quiet noise", () => {
  const tracker = new DirectionTracker();
  tracker.add(frame(40), 0, 0.4);
  tracker.add(frame(-40), 100, 1);
  expect(tracker.estimate(100).angle).toBeLessThan(0);
  const quiet = Uint8Array.from([0x00, 0x02, 0x00, 0xfe]);
  const normal = new DirectionTracker();
  const walking = new DirectionTracker();
  normal.add(frame(30, AudioSpeakerRole.Other, quiet), 0);
  walking.add(frame(30, AudioSpeakerRole.Other, quiet), 0, 0.6, 4);
  expect(normal.estimate(0).sector).toBe("left");
  expect(walking.estimate(0).sector).toBe("silence");
});

test("snapshot validates optional direction", () => {
  const row = {
    speakerName: "А",
    text: "да",
    isFinal: true,
    overlap: false,
    uncertain: false,
    speakerChange: false,
  };
  const decode = (direction: unknown) =>
    decodeSnapshot(JSON.stringify({ version: 1, captions: [{ ...row, direction }] }));
  expect(decode(90)).not.toBeNull();
  expect(decode(-91)).toBeNull();
  expect(decode("0")).toBeNull();
  expect(decode(null)).toBeNull();
});

const base = process.env.G2_DIRECTION_FIXTURE ?? "lab/recordings/direction";
test.skipIf(!existsSync(`${base}.jsonl`) || !existsSync(`${base}.wav`))(
  "replays labelled recording",
  () => {
    const wav = readFileSync(`${base}.wav`);
    let offset = 12;
    while (offset + 8 <= wav.length && wav.toString("ascii", offset, offset + 4) !== "data") {
      const size = wav.readUInt32LE(offset + 4);
      offset += 8 + size + (size % 2);
    }
    expect(wav.toString("ascii", offset, offset + 4)).toBe("data");
    const data = offset + 8;
    const rows = readFileSync(`${base}.jsonl`, "utf8")
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            t: number;
            at: number;
            n: number;
            dir: number;
            role: AudioSpeakerRole;
            label: string;
          },
      );
    const tracker = new DirectionTracker();
    const segments: { label: string; frames: number; counts: Record<string, number> }[] = [];
    for (const row of rows) {
      let segment = segments.at(-1);
      if (!segment || segment.label !== row.label) {
        segment = { label: row.label, frames: 0, counts: {} };
        segments.push(segment);
      }
      segment.frames++;
      const audioPcm = wav.subarray(data + row.at * 2, data + (row.at + row.n) * 2);
      tracker.add(frame(row.dir, row.role, audioPcm), row.t);
      const sector = tracker.estimate(row.t).sector;
      if (!["left", "right", "center"].includes(sector)) continue;
      segment.counts[sector] = (segment.counts[sector] ?? 0) + 1;
    }
    let correct = 0;
    for (const [label, expected] of [
      ["спереди", "center"],
      ["слева", "left"],
      ["справа", "right"],
      ["сзади", "center"],
    ]) {
      // Very short labels are transition markers, not sustained speech segments.
      const matching = segments.filter(
        (segment) => segment.label === label && segment.frames >= 100,
      );
      expect(matching.length).toBeGreaterThan(0);
      for (const segment of matching) {
        const entries = Object.entries(segment.counts).sort((a, b) => b[1] - a[1]);
        expect(entries[0]?.[0], `${label}: ${JSON.stringify(entries)}`).toBe(expected);
        correct += segment.counts[expected] ?? 0;
      }
    }
    // Baseline 1.8 s window: 867 correct of 1,333 frames (including silence/self).
    expect(correct).toBeGreaterThanOrEqual(867);
  },
);
