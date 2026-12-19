import {
  ImuReportPace,
  OsEventTypeList as Event,
  type EvenAppBridge,
  type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";

type Axis = "x" | "y" | "z";
type Vector = Record<Axis, number>;
const AXES: Axis[] = ["x", "y", "z"];

export class MotionTracker {
  private min: Vector = { x: Infinity, y: Infinity, z: Infinity };
  private max: Vector = { x: -Infinity, y: -Infinity, z: -Infinity };
  private current: Vector | null = null;

  imu(value: Vector, _at: number) {
    if (!AXES.every((axis) => Number.isFinite(value[axis]))) return;
    for (const axis of AXES) {
      this.min[axis] = Math.min(this.min[axis], value[axis]);
      this.max[axis] = Math.max(this.max[axis], value[axis]);
    }
    this.current = { ...value };
  }
  guess(): Axis | null {
    if (!this.current) return null;
    return AXES.reduce((best, axis) =>
      this.max[axis] - this.min[axis] > this.max[best] - this.min[best] ? axis : best,
    );
  }
  render() {
    const line = (axis: Axis) =>
      this.current
        ? `${axis}: ${this.current[axis].toFixed(2)} [${this.min[axis].toFixed(2)}…${this.max[axis].toFixed(2)}]`
        : `${axis}: —`;
    return `Акселерометр · данные в g\n${AXES.map(line).join("\n")}\nОсь движения: ${this.guess() ?? "—"}\nПоворот влево/вправо не измеряется\nТап: стоп · Двойной тап: меню`;
  }
}

export function openImu(
  bridge: Pick<EvenAppBridge, "audioControl"> & Partial<Pick<EvenAppBridge, "imuControl">>,
  show: (text: string) => void,
) {
  let phase: "off" | "starting" | "on" | "stopping" | "retry" = "off";
  let tracker = new MotionTracker();
  let timer: ReturnType<typeof setInterval> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let opening: Promise<boolean> | undefined;
  let stopping: Promise<boolean> | undefined;
  const close = () => bridge.imuControl?.(false).catch(() => false) ?? Promise.resolve(true);
  function stop(): Promise<boolean> {
    if (phase === "off") return Promise.resolve(true);
    if (stopping) return stopping;
    phase = "stopping";
    clearInterval(timer);
    clearTimeout(timeout);
    const pending = opening;
    stopping = (async () => {
      let ok = await close();
      if (pending) {
        await pending;
        ok = await close();
      }
      phase = ok ? "off" : "retry";
      show(
        ok
          ? "Акселерометр · выключен\nТап: начать заново"
          : "Не удалось отключить датчики!\nТап: повторить стоп",
      );
      stopping = undefined;
      return ok;
    })();
    return stopping;
  }
  async function toggle() {
    if (phase !== "off") return stop();
    tracker = new MotionTracker();
    phase = "starting";
    show("Акселерометр · запуск…\nТап: отменить");
    timeout = setTimeout(() => void stop(), 180000);
    opening =
      bridge.imuControl?.(true, ImuReportPace.P100).catch(() => false) ?? Promise.resolve(false);
    const ok = await opening;
    opening = undefined;
    if (phase !== "starting") return;
    if (!ok) {
      const closed = await stop();
      if (closed) show("Нет доступа к IMU\nТап: повторить");
      return;
    }
    phase = "on";
    show(tracker.render());
    timer = setInterval(() => show(tracker.render()), 250);
  }
  show("Акселерометр · выключен\nБез записи · тап: тест до 3 минут\nДвойной тап: меню");
  return {
    stop,
    handle(this: void, event: EvenHubEvent, type?: Event) {
      if (phase === "on") {
        const data = event.sysEvent?.imuData;
        if (
          event.sysEvent?.eventType === Event.IMU_DATA_REPORT &&
          data &&
          typeof data.x === "number" &&
          typeof data.y === "number" &&
          typeof data.z === "number"
        )
          tracker.imu({ x: data.x, y: data.y, z: data.z }, performance.now());
      }
      if (
        type === Event.CLICK_EVENT &&
        (event.sysEvent || event.textEvent?.eventType === Event.CLICK_EVENT)
      )
        void toggle();
    },
  };
}
