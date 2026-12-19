import {
  AudioInputSource,
  CreateStartUpPageContainer,
  ImuReportPace,
  OsEventTypeList as Event,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  type EvenAppBridge,
  type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import { latest } from "./latest";
import { microphone } from "./audio";
import { DirectionTracker, formatDirection } from "./direction";
import { openImu } from "./imu";
import { openParasloy, type ParasloyStatus } from "./parasloy";
import { MotionTracker } from "./motion";
import { openRecorder } from "./recorder";
import { startHeartbeat } from "./heartbeat";
import { rasterize, showBitmap } from "./bitmap";
import { EMOTICONS, CaptionRing, layoutConversation, nativeMeasure, NATIVE_COLS } from "./captions";
import { runCaptionTest, type Display } from "./cyrillic";
import { dialogue, dialogueTurns, FRAME_MS } from "./dialogue";
import { tilePage, tilePageIndex, tileUpdates, type TileSnapshot } from "./tiles";

// Set false to restore the original single-container text menu.
const USE_TILE_MENU = true;

type Bridge = Display &
  Pick<EvenAppBridge, "audioControl"> &
  Partial<Pick<EvenAppBridge, "imuControl">>;
type Report = (message: string, text?: string) => void;
const tests = [
  ["conversation", "Разговор"],
  ["glasses", "Микрофон G2"],
  ["direction", "Направление"],
  ["imu", "Акселерометр"],
  ["phone", "Микрофон телефона"],
  ["rec", "Запись G2 + метки"],
  ["recphone", "Запись телефона"],
  ["bridge", "Пара слов"],
  ["legacy", "Старые пробы"],
] as const;
const legacyTests = [
  ["sizes", "Шрифт Б / В / Г"],
  ["lines", "Строки А / Б"],
  ["captions", "Смена реплик"],
  ["ruler", "Линейка"],
  ["frame", "Рамка"],
  ["smiles", "Смайлы"],
] as const;
const target = { containerID: 1, containerName: "lab" };
function page(content: string, border = false) {
  return {
    containerTotalNum: 1,
    textObject: [
      new TextContainerProperty({
        ...target,
        content,
        xPosition: 12,
        yPosition: 4,
        width: 552,
        height: 280,
        paddingLength: border ? 4 : 0,
        borderWidth: border ? 1 : 0,
        borderColor: 1,
        isEventCapture: 1,
      }),
    ],
  };
}

export { latest } from "./latest";

export async function startLab(
  bridge: Bridge,
  report: Report,
  onParasloyStatus?: (status: ParasloyStatus) => void,
) {
  let selected = 0;
  let legacy = false;
  const currentTests = () => (legacy ? legacyTests : tests);
  let ended = false;
  let state: "menu" | "test" | "busy" | "closed" = "busy";
  let dispose: (() => Promise<boolean>) | undefined;
  let handle: ((event: EvenHubEvent, type?: Event) => void) | undefined;
  let unsubscribe: (() => void) | undefined;
  let heartbeat: ReturnType<typeof startHeartbeat> | undefined;
  const menu = () =>
    currentTests()
      .map(([, title], i) => `${selected === i ? ">" : " "} ${i + 1}  ${title}`)
      .join("\n") + `\nПульс: ${heartbeat?.status() ?? "соединение"} · Свайп / тап`;
  const send = (content: string) =>
    bridge.textContainerUpgrade(new TextContainerUpgrade({ ...target, content }));
  const snapshot = (): TileSnapshot => ({
    items: currentTests(),
    selected,
    heartbeat: heartbeat?.status() ?? "соединение",
    group: legacy ? "legacy" : "main",
  });
  let displayed: TileSnapshot | undefined;
  const menuPage = () => (USE_TILE_MENU ? tilePage(snapshot()) : page(menu()));
  const menuOutput = latest(
    async (text) => {
      if (state !== "menu") return;
      if (!USE_TILE_MENU) {
        if (!(await send(text))) throw new Error();
      } else {
        const next = snapshot();
        const previous = displayed;
        displayed = undefined;
        if (
          !previous ||
          previous.group !== next.group ||
          tilePageIndex(previous.selected) !== tilePageIndex(next.selected)
        ) {
          if (!(await bridge.rebuildPageContainer(new RebuildPageContainer(tilePage(next)))))
            throw new Error();
        } else {
          for (const update of tileUpdates(previous, next)) {
            if (!(await bridge.textContainerUpgrade(update))) throw new Error();
          }
        }
        displayed = next;
      }
      if (state === "menu") report("Выбор пробы", text);
    },
    () => report("Не удалось обновить меню"),
  );

  async function back() {
    if (state === "closed" || state === "busy") return;
    state = "busy";
    if (dispose && !(await dispose())) {
      state = "test";
      report("Проверь отключение микрофона. Двойной тап: повторить.");
      return;
    }
    if (ended) return;
    dispose = undefined;
    handle = undefined;
    const text = menu();
    const ok = await bridge
      .rebuildPageContainer(new RebuildPageContainer(menuPage()))
      .catch(() => false);
    displayed = ok && USE_TILE_MENU ? snapshot() : undefined;
    state = ok ? "menu" : "test";
    report(ok ? "Выбор пробы" : "Сбой меню. Двойной тап: повторить.", text);
  }

  async function open() {
    state = "busy";
    await menuOutput.idle();
    if (ended) return;
    const [mode, title] = currentTests()[selected];
    if (mode === "legacy") {
      legacy = true;
      selected = 0;
      state = "menu";
      menuOutput.post(menu());
      return;
    }
    if (mode === "lines" || mode === "sizes" || mode === "captions") {
      // This test has its own tap handler; do not consume its double tap twice.
      unsubscribe?.();
      const resume = () => {
        state = "test";
        unsubscribe = bridge.onEvenHubEvent(onEvent);
        void back();
      };
      await runCaptionTest(bridge, report, mode, resume).catch(resume);
      return;
    }
    const ready = await bridge
      .rebuildPageContainer(
        new RebuildPageContainer(page(title, mode === "frame" || mode === "bridge")),
      )
      .catch(() => false);
    if (ended) return;
    if (!ready) {
      state = "menu";
      report("Не удалось открыть пробу");
      return;
    }
    state = "test";
    let stopped = false;
    let last: Uint8Array[] | undefined;
    let failed = false;
    let brightness = 4;
    let renderedSize: number | undefined;
    const output = latest(
      async (text) => {
        const start = performance.now();
        if (mode === "conversation") {
          const frame = JSON.parse(text) as {
            size: number;
            shown: number;
            slots: boolean;
          };
          const header = `${frame.size ? `${frame.size} px` : "Текст"} · ${frame.slots ? "Слоты" : "Лента"}`;
          const content = (measure: (s: string) => number, width: number) => {
            const layout = { measure, width, bitmap: !!frame.size };
            const ring = new CaptionRing(layout, 8);
            if (frame.slots) {
              for (let i = 0; i <= frame.shown; i++) {
                ring.update(dialogue[i][dialogue[i].length - 1], dialogueTurns[i]);
              }
            }
            const body = frame.slots
              ? ring.render()
              : layoutConversation(
                  dialogue[frame.shown],
                  dialogueTurns[frame.shown],
                  false,
                  layout,
                  8,
                );
            const rows = `${header}\n${body}`.split("\n");
            if (frame.size) while (rows.length < 10) rows.push("");
            return rows.join("\n");
          };
          let displayText = content(nativeMeasure, NATIVE_COLS);
          if (frame.size) {
            const images = rasterize((measure, width) => {
              displayText = content(measure, width);
              return displayText;
            }, frame.size);
            const reuse = renderedSize !== undefined && renderedSize !== 0 && !!last;
            const ok = await showBitmap(bridge, images, reuse, () => stopped, last);
            if (!ok) {
              last = undefined;
              renderedSize = undefined;
              throw new Error();
            }
            last = images;
          } else if (renderedSize !== 0) {
            if (
              !(await bridge.rebuildPageContainer(
                new RebuildPageContainer(page(displayText, true)),
              ))
            )
              throw new Error();
            last = undefined;
          } else if (!(await send(displayText))) throw new Error();
          renderedSize = frame.size;
          text = displayText;
        } else if (mode === "bridge") {
          if (
            !(await bridge.textContainerUpgrade(
              new TextContainerUpgrade({ ...target, content: text, textColor: brightness }),
            ))
          )
            throw new Error();
        } else if (!(await send(text))) throw new Error();
        if (!stopped)
          report(
            `${title} · ответ SDK ${Math.round(performance.now() - start)} мс`,
            mode === "bridge" ? undefined : text,
          );
        failed = false;
      },
      () => {
        if (!failed) report("Ошибка вывода. Двойной тап: меню.");
        failed = true;
      },
    );
    let stop: () => Promise<boolean> = async () => true;
    dispose = async () => {
      if (!(await stop())) return false;
      stopped = true;
      output.stop();
      return true;
    };

    if (mode === "imu") {
      const imu = openImu(bridge, output.post);
      handle = imu.handle;
      stop = imu.stop;
    } else if (
      mode === "glasses" ||
      mode === "phone" ||
      mode === "rec" ||
      mode === "recphone" ||
      mode === "direction"
    ) {
      let tracker = new DirectionTracker();
      let motion = new MotionTracker();
      let imuActive = false;
      const directionBridge = {
        audioControl: async (on: boolean, source?: AudioInputSource) => {
          if (on) motion = new MotionTracker();
          imuActive = false;
          const results = await Promise.all([
            bridge.audioControl(on, source).catch(() => false),
            bridge.imuControl?.(on, on ? ImuReportPace.P100 : undefined).catch(() => false) ??
              Promise.resolve(!on),
          ]);
          if (on && results.every(Boolean)) imuActive = true;
          return results.every(Boolean);
        },
      };
      const recording = mode === "rec" || mode === "recphone";
      const mic = microphone(
        mode === "direction" ? directionBridge : bridge,
        mode === "glasses" || mode === "rec" || mode === "direction"
          ? AudioInputSource.Glasses
          : AudioInputSource.Phone,
        output.post,
        recording ? (name) => openRecorder(name) : undefined,
        mode === "direction"
          ? {
              cleanupOnFailure: true,
              onFrame: (frame) => {
                const now = performance.now();
                const reading = motion.reading(now);
                tracker.add(frame, now, reading.weight, reading.extraMarginDb);
              },
              render: (now) => {
                const reading = motion.reading(now);
                const state =
                  reading.state === "still"
                    ? "неподвижна"
                    : reading.state === "moving"
                      ? "движется"
                      : "идёт";
                const status = reading.available
                  ? `голова: ${state} · наклон ${Math.round(reading.roll)}°\nвес: ${reading.weight.toFixed(2)}`
                  : "голова: нет данных IMU";
                return `${formatDirection(tracker.estimate(now))}\n${status}`;
              },
              reset: () => {
                tracker = new DirectionTracker();
                motion = new MotionTracker();
              },
            }
          : undefined,
      );
      output.post(
        recording
          ? `${title}\nВыключен\nТап: запись до 15 минут на ПК\nСвайп: метка позиции\nДвойной тап: меню`
          : `${title}\nВыключен · без записи\nТап: тест до ${mode === "direction" ? 3 + " минут" : 60 + " секунд"}\nДвойной тап: меню`,
      );
      handle = (event, type) => {
        const imu = event.sysEvent?.imuData;
        if (
          mode === "direction" &&
          imuActive &&
          event.sysEvent?.eventType === Event.IMU_DATA_REPORT &&
          imu &&
          typeof imu.x === "number" &&
          typeof imu.y === "number" &&
          typeof imu.z === "number"
        )
          motion.add({ x: imu.x, y: imu.y, z: imu.z }, performance.now());
        if (event.audioEvent) mic.feed(event.audioEvent);
        else if (
          type === Event.CLICK_EVENT &&
          (event.sysEvent || event.textEvent?.eventType === Event.CLICK_EVENT)
        )
          void mic.toggle();
        else if (type === Event.SCROLL_TOP_EVENT || type === Event.SCROLL_BOTTOM_EVENT)
          mic.relabel(type === Event.SCROLL_TOP_EVENT ? -1 : 1);
      };
      stop = mic.stop;
    } else if (mode === "ruler") {
      const sample = "абвгдежзийклмнопрстуфхцчшщэюя";
      output.post(
        [40, 44, 48, 52, 56].map((n) => `${n} ${sample.repeat(2).slice(0, n)}|`).join("\n") +
          "\n| = конец · Двойной тап: меню",
      );
    } else if (mode === "frame") {
      output.post("Рамка: сплошная (native)\nДвойной тап: меню");
    } else if (mode === "smiles") {
      let pageIndex = 0;
      const columns = 3;
      const perPage = 15;
      const pages = Math.ceil(EMOTICONS.length / perPage);
      const render = () => {
        const items = EMOTICONS.slice(pageIndex * perPage, (pageIndex + 1) * perPage);
        const lines = Array.from(
          { length: Math.ceil(items.length / columns) },
          (_, i) =>
            `${i + 1} ${items
              .slice(i * columns, i * columns + columns)
              .map((face, column) => `${column + 1}:${face}`)
              .join("  ")}`,
        );
        output.post(
          `Смайлы ${pageIndex + 1}/${pages}\n${lines.join("\n")}\nСвайп: страница · Двойной тап: меню`,
        );
      };
      render();
      handle = (_, type) => {
        if (type === Event.SCROLL_TOP_EVENT || type === Event.SCROLL_BOTTOM_EVENT) {
          pageIndex = (pageIndex + (type === Event.SCROLL_TOP_EVENT ? -1 : 1) + pages) % pages;
          render();
        }
      };
    } else if (mode === "bridge") {
      const client = openParasloy(
        bridge,
        (text, color) => {
          brightness = color;
          output.post(text.replaceAll("\t", " "));
        },
        onParasloyStatus,
      );
      handle = (event) => client.handle(event);
      stop = () => client.stop();
    } else {
      let i = 0;
      let shown = 0;
      let size = 0;
      let slots = true;
      const sizes = [0, 24, 28];
      const render = () => output.post(JSON.stringify({ size, shown, slots }));
      const tick = () => {
        shown = i;
        i = (i + 1) % dialogue.length;
        render();
      };
      tick();
      const timer = setInterval(tick, FRAME_MS);
      handle = (_, type) => {
        if (type === Event.CLICK_EVENT) slots = !slots;
        else if (type === Event.SCROLL_TOP_EVENT || type === Event.SCROLL_BOTTOM_EVENT) {
          const direction = type === Event.SCROLL_BOTTOM_EVENT ? 1 : -1;
          size = sizes[(sizes.indexOf(size) + direction + sizes.length) % sizes.length];
        } else return;
        render();
      };
      stop = async () => {
        clearInterval(timer);
        return true;
      };
    }
  }

  function onEvent(event: EvenHubEvent) {
    const { sysEvent, textEvent } = event;
    const type =
      sysEvent?.eventType ??
      textEvent?.eventType ??
      (sysEvent || textEvent ? Event.CLICK_EVENT : undefined);
    if (type === Event.SYSTEM_EXIT_EVENT || type === Event.ABNORMAL_EXIT_EVENT) {
      ended = true;
      state = "closed";
      unsubscribe?.();
      menuOutput.stop();
      heartbeat?.close();
      void dispose?.();
      return;
    }
    if (state === "test") {
      if (
        type === Event.DOUBLE_CLICK_EVENT ||
        (type === Event.FOREGROUND_EXIT_EVENT && currentTests()[selected][0] !== "bridge")
      )
        void back();
      else handle?.(event, type);
    } else if (state === "menu") {
      if (type === Event.CLICK_EVENT) void open();
      else if (type === Event.DOUBLE_CLICK_EVENT && legacy) {
        legacy = false;
        selected = tests.findIndex(([mode]) => mode === "legacy");
        menuOutput.post(menu());
      } else if (type === Event.DOUBLE_CLICK_EVENT) {
        state = "busy";
        void menuOutput
          .idle()
          .then(() => bridge.shutDownPageContainer(0))
          .catch(() => false)
          .then((ok) => {
            if (ok) {
              state = "closed";
              menuOutput.stop();
              heartbeat?.close();
              unsubscribe?.();
            } else state = "menu";
          });
      } else if (type === Event.SCROLL_TOP_EVENT || type === Event.SCROLL_BOTTOM_EVENT) {
        selected =
          (selected + (type === Event.SCROLL_TOP_EVENT ? -1 : 1) + currentTests().length) %
          currentTests().length;
        menuOutput.post(menu());
      }
    }
  }
  const result = await bridge.createStartUpPageContainer(
    new CreateStartUpPageContainer(menuPage()),
  );
  if (result !== StartUpPageCreateResult.success) throw new Error(`Startup: ${result}`);
  displayed = USE_TILE_MENU ? snapshot() : undefined;
  state = "menu";
  heartbeat = startHeartbeat(
    () => `${state}${state === "menu" ? (legacy ? ":legacy" : ":main") : ""}`,
    () => {
      if (state === "menu") menuOutput.post(menu());
    },
  );
  report("Выбор пробы", menu());
  unsubscribe = bridge.onEvenHubEvent(onEvent);
  const leave = () => {
    if (state === "test") void back();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && currentTests()[selected][0] !== "bridge") leave();
    });
  }
}
