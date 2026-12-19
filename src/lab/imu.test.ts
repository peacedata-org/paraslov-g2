import { expect, test } from "vite-plus/test";
import { MotionTracker } from "./imu";

test("raw accelerometer range without an impossible front/back verdict", () => {
  const tracker = new MotionTracker();
  expect(tracker.guess()).toBeNull();
  tracker.imu({ x: 1, y: 2, z: 3 }, 0);
  tracker.imu({ x: 2, y: -8, z: 5 }, 100);
  expect(tracker.guess()).toBe("y");
  expect(tracker.render()).toContain("Акселерометр");
  expect(tracker.render()).not.toMatch(/спереди|сзади/);
});
