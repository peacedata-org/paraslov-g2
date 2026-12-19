import { afterEach, expect, it, vi } from "vitest";
import { startHeartbeat } from "./heartbeat";

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 0;
  bufferedAmount = 0;
  onopen?: () => void;
  onclose?: () => void;
  onerror?: () => void;
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = 3;
    this.onclose?.();
  });
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeSocket.instances = [];
});

it("sends diagnostic state every five seconds, reconnects, and stops on close", () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("document", { visibilityState: "hidden" });
  const changed = vi.fn();
  const heartbeat = startHeartbeat(() => "menu:main", changed);
  const first = FakeSocket.instances[0];
  expect(first.url).toBe("ws://127.0.0.1:17833/ping/v1");
  first.open();
  expect(heartbeat.status()).toBe("связь");
  vi.advanceTimersByTime(5000);
  expect(JSON.parse(first.send.mock.calls[0][0])).toEqual({
    uptime: 5,
    visibilityState: "hidden",
    menuState: "menu:main",
  });
  first.close();
  expect(heartbeat.status()).toBe("нет связи");
  vi.advanceTimersByTime(5000);
  expect(FakeSocket.instances).toHaveLength(2);
  const second = FakeSocket.instances[1];
  second.open();
  heartbeat.close();
  vi.advanceTimersByTime(10000);
  expect(FakeSocket.instances).toHaveLength(2);
  expect(second.close).toHaveBeenCalledOnce();
});

it("retries a connection stuck in CONNECTING", () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  const heartbeat = startHeartbeat(
    () => "test",
    () => {},
  );
  const first = FakeSocket.instances[0];
  vi.advanceTimersByTime(10000);
  expect(first.close).toHaveBeenCalledOnce();
  expect(FakeSocket.instances).toHaveLength(2);
  heartbeat.close();
});
