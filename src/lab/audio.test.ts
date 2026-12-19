import { afterEach, expect, test, vi } from "vite-plus/test";
import { AudioEvent, AudioInputSource as Mic, AudioSpeakerRole } from "@evenrealities/even_hub_sdk";
import { AudioWindow, microphone } from "./audio";

afterEach(() => vi.useRealTimers());

const sample = new AudioEvent({
  source: Mic.Glasses,
  speakerRole: AudioSpeakerRole.Other,
  direction: 0,
  audioPcm: Uint8Array.from([1, 0, 64, 0, 192, 1]).subarray(1, 5),
});

test("signed PCM with a byte offset; zero direction is not missing", () => {
  const meter = new AudioWindow();
  meter.add(sample);
  expect(meter.describe(500)).toContain("RMS -6   пик -6 dBFS");
  expect(meter.describe(500)).toContain("Направление: 0 (raw)");
  expect(meter.describe(500)).toContain("Роль: другой");
  expect(meter.bytes).toBe(4);
});

test("no invented role or direction for legacy frames, silence and corrupt frames", () => {
  const meter = new AudioWindow();
  meter.add(new AudioEvent({ audioPcm: new Uint8Array(3) }));
  expect(meter.frames).toBe(0);
  meter.add(new AudioEvent({ audioPcm: new Uint8Array(16000) }));
  const result = meter.describe(500);
  expect(result).toContain("неясно");
  expect(result).toContain("Направление: нет");
  expect(result).toContain("32.0 кБ/с");
});

test("opt in, filter other input, auto stop once; no subsequent meter writes", async () => {
  vi.useFakeTimers();
  const audioControl = vi.fn(async () => true);
  const show = vi.fn();
  const mic = microphone({ audioControl }, Mic.Glasses, show);
  expect(audioControl).not.toHaveBeenCalled();
  await mic.toggle();
  mic.feed(new AudioEvent({ source: Mic.Phone, audioPcm: Uint8Array.of(1, 2) }));
  await vi.advanceTimersByTimeAsync(500);
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining("Нет аудиоданных"));
  mic.feed(sample);
  await vi.advanceTimersByTimeAsync(500);
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining("другой"));
  await vi.advanceTimersByTimeAsync(59_000);
  expect(audioControl.mock.calls).toEqual([[true, Mic.Glasses], [false]]);
  show.mockClear();
  await vi.advanceTimersByTimeAsync(5000);
  expect(show).not.toHaveBeenCalled();
});

test("direction hook is opt-in, filters source and stops after three minutes", async () => {
  vi.useFakeTimers();
  const audioControl = vi.fn(async () => true);
  const onFrame = vi.fn();
  const render = vi.fn(() => "направление");
  const reset = vi.fn();
  const show = vi.fn();
  const mic = microphone({ audioControl }, Mic.Glasses, show, undefined, {
    onFrame,
    render,
    reset,
  });
  mic.feed(sample);
  expect(onFrame).not.toHaveBeenCalled();
  await mic.toggle();
  mic.feed(new AudioEvent({ source: Mic.Phone, audioPcm: pcmForTest() }));
  mic.feed(new AudioEvent({ source: Mic.Glasses, audioPcm: pcmForTest() }));
  expect(onFrame).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(250);
  expect(show).toHaveBeenLastCalledWith("направление");
  await vi.advanceTimersByTimeAsync(179_750);
  expect(audioControl.mock.calls).toEqual([[true, Mic.Glasses], [false]]);
  expect(reset).toHaveBeenCalledOnce();
});

function pcmForTest() {
  return Uint8Array.of(0, 1);
}

test("permission denied, failed stop and retry never silently start a second capture", async () => {
  vi.useFakeTimers();
  const audioControl = vi.fn(async () => true).mockResolvedValueOnce(false);
  const show = vi.fn();
  const mic = microphone({ audioControl }, Mic.Phone, show);
  await mic.toggle();
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining("нет доступа"));
  await mic.toggle();
  audioControl.mockResolvedValueOnce(false);
  expect(await mic.stop()).toBe(false);
  await mic.toggle();
  expect(audioControl.mock.calls).toEqual([[true, Mic.Phone], [true, Mic.Phone], [false], [false]]);
});

test("partial startup failure is cleaned up and a failed cleanup can be retried", async () => {
  const audioControl = vi
    .fn(async () => true)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(false);
  const show = vi.fn();
  const mic = microphone({ audioControl }, Mic.Glasses, show, undefined, {
    onFrame: vi.fn(),
    render: () => "",
    reset: vi.fn(),
    cleanupOnFailure: true,
  });
  await mic.toggle();
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining("Не удалось отключить"));
  await mic.toggle();
  expect(audioControl.mock.calls).toEqual([[true, Mic.Glasses], [false], [false]]);
});

test("an opening request resolved after cancellation is closed again", async () => {
  let grant!: (ok: boolean) => void;
  const audioControl = vi
    .fn(async () => true)
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((r) => {
          grant = r;
        }),
    );
  const mic = microphone({ audioControl }, Mic.Glasses, vi.fn());
  const start = mic.toggle();
  const stop = mic.stop();
  grant(true);
  await Promise.all([start, stop]);
  expect(audioControl.mock.calls).toEqual([[true, Mic.Glasses], [false], [false]]);
});
