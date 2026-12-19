import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  evenHubEventFromJson,
  OsEventTypeList as Event,
  Sys_ItemEvent,
  Text_ItemEvent,
} from "@evenrealities/even_hub_sdk";
import { gesture } from "../src/glasses";
import { LatestFrame } from "../src/output";

it("handles the missing zero click code used by the G2 host on both temples", () => {
  for (const eventSource of [1, 3]) {
    const event = evenHubEventFromJson({ type: "sysEvent", jsonData: { eventSource } });
    expect(gesture(event)).toBe("step");
  }
});

it("accepts temple input and separates lifecycle events from taps", () => {
  expect(gesture({ sysEvent: new Sys_ItemEvent({ eventType: Event.CLICK_EVENT }) })).toBe("step");
  expect(gesture({ textEvent: new Text_ItemEvent({ containerID: 1 }) })).toBe("step");
  expect(gesture({ textEvent: new Text_ItemEvent({ eventType: Event.SCROLL_TOP_EVENT }) })).toBe(
    "left",
  );
  expect(gesture({ sysEvent: new Sys_ItemEvent({ eventType: Event.SCROLL_BOTTOM_EVENT }) })).toBe(
    "right",
  );
  expect(gesture({ sysEvent: new Sys_ItemEvent({ eventType: Event.DOUBLE_CLICK_EVENT }) })).toBe(
    "exit",
  );
  expect(gesture({ sysEvent: new Sys_ItemEvent({ eventType: Event.FOREGROUND_EXIT_EVENT }) })).toBe(
    "pause",
  );
  expect(
    gesture({ sysEvent: new Sys_ItemEvent({ eventType: Event.FOREGROUND_ENTER_EVENT }) }),
  ).toBe("resume");
  expect(gesture({ sysEvent: new Sys_ItemEvent({ eventType: Event.SYSTEM_EXIT_EVENT }) })).toBe(
    "stop",
  );
  expect(gesture({})).toBeUndefined();
});

describe("image backpressure", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps one in flight even if stalled, then samples only the newest state", async () => {
    const confirmed = vi.fn();
    const status = vi.fn();
    let state = 0;
    const sent: number[] = [];
    let release!: () => void;
    const output = new LatestFrame(
      () => {
        sent.push(state);
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      status,
      confirmed,
    );
    output.request();
    await vi.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 10; i++) {
      state++;
      output.request();
    }
    await vi.advanceTimersByTimeAsync(4000);
    expect(status).toHaveBeenCalledWith("G2 · waiting for SDK");
    expect(sent).toEqual([0]);
    expect(confirmed).not.toHaveBeenCalled();
    release();
    await vi.advanceTimersByTimeAsync(5);
    expect(sent).toEqual([0, 10]);
    expect(confirmed).toHaveBeenCalledTimes(1);
    output.stop();
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(confirmed).toHaveBeenCalledTimes(1);
  });

  it("limits starts to four per second and suspends in the background", async () => {
    const send = vi.fn(async () => {});
    const output = new LatestFrame(send, vi.fn(), vi.fn());
    output.request();
    await vi.advanceTimersByTimeAsync(1);
    output.request();
    await vi.advanceTimersByTimeAsync(248);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(send).toHaveBeenCalledTimes(2);
    output.pause(true);
    output.request();
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(2);
    output.pause(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("does not credit a frame cancelled during encoding", async () => {
    const confirmed = vi.fn();
    const output = new LatestFrame(async () => false as const, vi.fn(), confirmed);
    output.request();
    await vi.advanceTimersByTimeAsync(1000);
    expect(confirmed).not.toHaveBeenCalled();
  });

  it("bounds automatic retries and never credits failed frames", async () => {
    const send = vi.fn(async (): Promise<void> => {
      throw new Error("offline");
    });
    const confirmed = vi.fn();
    const output = new LatestFrame(send, vi.fn(), confirmed);
    output.request();
    await vi.advanceTimersByTimeAsync(30000);
    expect(send).toHaveBeenCalledTimes(3);
    expect(confirmed).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(undefined);
    output.request();
    await vi.advanceTimersByTimeAsync(1);
    expect(confirmed).toHaveBeenCalledTimes(1);
  });
});
