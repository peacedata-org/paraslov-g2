import { expect, test } from "vite-plus/test";
import { MotionTracker, motionWeight } from "./motion";

test("weights and stable tilt", () => {
  expect(motionWeight("still", 10)).toBe(1);
  expect(motionWeight("moving", 25)).toBeCloseTo(0.35);
  expect(motionWeight("walking", 40)).toBeCloseTo(0.24);
  const tracker = new MotionTracker();
  for (let t = 0; t <= 3000; t += 100) tracker.add({ x: 0, y: 0, z: 1 }, t);
  expect(tracker.reading(3000)).toMatchObject({ state: "still", weight: 1 });
  const tilt = Math.PI / 6;
  for (let t = 3100; t <= 5000; t += 100)
    tracker.add({ x: 0, y: Math.sin(tilt), z: Math.cos(tilt) }, t);
  expect(tracker.reading(5000).roll).toBeCloseTo(30, 0);
  expect(tracker.reading(5000).weight).toBeCloseTo(0.6, 1);
  expect(tracker.reading(6100).available).toBe(false);
});

test("fast tilt is moving and rhythmic magnitude is walking after two seconds", () => {
  const tracker = new MotionTracker();
  tracker.add({ x: 0, y: 0, z: 1 }, 0);
  tracker.add({ x: 0, y: 0.7, z: 0.7 }, 100);
  expect(tracker.reading(100).state).toBe("moving");
  const walking = new MotionTracker();
  for (let t = 0; t <= 2500; t += 50)
    walking.add({ x: 0, y: 0, z: 1 + 0.08 * Math.sin((2 * Math.PI * 2 * t) / 1000) }, t);
  expect(walking.reading(2500)).toMatchObject({ state: "walking", extraMarginDb: 4 });
});

test("low sampling rate uses sustained jitter fallback", () => {
  const tracker = new MotionTracker();
  for (let t = 0; t <= 2500; t += 250) tracker.add({ x: 0, y: 0, z: t % 500 ? 1.06 : 0.94 }, t);
  expect(tracker.reading(2500).state).toBe("walking");
});
