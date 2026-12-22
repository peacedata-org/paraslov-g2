import {
  DeviceConnectType,
  DeviceModel,
  OsEventTypeList as Event,
  waitForEvenAppBridge,
  type EvenAppBridge,
  type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import { createDisplay } from "./display";
import { openParasloy, standby, type ParasloyStatus } from "../src/lab/parasloy";
import { glassesLabel } from "../src/lab/status";
import type { Preferences } from "../src/lab/preferences";
import { setupSettings } from "./settings";

const label = (id: string, value: string, ready = false) => {
  const node = document.getElementById(id)!;
  if (node.textContent !== value) node.textContent = value;
  node.toggleAttribute("data-ready", ready);
};
const stop = document.querySelector<HTMLButtonElement>("#stop")!;
const resume = document.querySelector<HTMLButtonElement>("#resume")!;
const background = document.getElementById("background")!;
let configure: ((settings: Preferences) => void) | undefined;
const settings = setupSettings((value) => configure?.(value));
function status({ connection, framesPerSecond, microphoneFailed }: ParasloyStatus) {
  const connected = connection === "connected";
  const audio = framesPerSecond > 0;
  label("mic", audio ? "Есть звук" : "Нет звука", audio);
  label(
    "link",
    connected ? "На связи" : connection === "retry" ? "Нет связи" : "Подключение…",
    connected,
  );
  if (microphoneFailed) {
    label("title", "Микрофон не вернулся");
    label("hint", "Перезапустите плагин в Even Hub.");
  } else if (connected) {
    label("title", audio ? "Слушаю" : "Ожидаю звук");
    label(
      "hint",
      audio
        ? "Субтитры видны только на очках."
        : "Проверьте подключение очков и доступ Even к микрофону.",
    );
  } else {
    label("title", connection === "retry" ? "Нет соединения" : "Подключение…");
    label(
      "hint",
      "В приложении «Пара слов» откройте «Подключённые устройства» и включите очки G2.",
    );
  }
}

async function run(bridge: EvenAppBridge) {
  // Don't briefly show a user's own words while the saved visibility loads.
  await Promise.race([
    settings.connect(bridge),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]);
  const diagnostics = { retries: 0, displayErrors: 0 };
  // `ending` covers one attempt to close; `ended` stays, so a failed close
  // can be repeated but the conversation and its microphone never come back.
  let ending = false;
  let ended = false;
  let paused = false;
  let restartAdvised = false;
  const display = await createDisplay(bridge, standby("(o_o)", "Пара слов", "Подключение…"), () => {
    diagnostics.displayErrors = Math.min(0x7fffffff, diagnostics.displayErrors + 1);
    // The restart advice is the only way out of a lost microphone: keep it.
    if (restartAdvised && !paused && !ended) return;
    label("hint", "Не удалось обновить текст. Проверьте соединение с очками.");
  });
  let stopping: Promise<boolean> | undefined;
  let click: ReturnType<typeof setTimeout> | undefined;
  const show = (content: string, textColor = settings.current().brightness) => {
    const { frame, marker, layout } = settings.current();
    // A cleared compact screen is empty: no full-size frame over the view.
    const framed = frame && (layout === "full" || content.trim() !== "");
    display.post({ content, textColor, frame: framed, marker });
    return display.idle();
  };
  const start = () =>
    openParasloy(
      bridge,
      show,
      (value) => {
        if (ended || paused) return;
        restartAdvised = Boolean(value.microphoneFailed);
        status(value);
      },
      settings.current(),
      diagnostics,
    );
  let session = start();
  let glassesSn: string | undefined;
  let glassesLost = false;
  const unsubscribeStatus = bridge.onDeviceStatusChanged((device) => {
    // Only the confirmed glasses count: not a ring, and nothing before they are named.
    if (!glassesSn || device.sn !== glassesSn) return;
    const type = device.connectType;
    label("device", glassesLabel(type));
    if (type === DeviceConnectType.Disconnected || type === DeviceConnectType.ConnectionFailed)
      glassesLost = true;
    else if (type === DeviceConnectType.Connected && glassesLost) {
      glassesLost = false;
      if (!ending) display.refresh();
    }
    if (!ended && !paused) session.device(type);
  });
  void bridge
    .getDeviceInfo()
    .then((device) => {
      // The SDK reads an unknown or missing model as a G1: "any glasses" is not enough.
      const glasses = device?.model === DeviceModel.G2 && device.sn ? device : undefined;
      glassesSn = glasses?.sn;
      label("device", glassesLabel(glasses?.status?.connectType));
    })
    .catch(() => label("device", "Неизвестно"));
  function halt() {
    stopping ??= session.stop().catch(() => false);
    return stopping;
  }
  function pauseScreen() {
    const hint =
      settings.current().tap === "pause"
        ? "Коснитесь дужки, чтобы продолжить"
        : "Продолжить можно на телефоне";
    void show(standby("Пауза", hint));
  }
  configure = (value) => {
    clearTimeout(click);
    if (ended) return;
    if (paused) pauseScreen();
    else session.configure(value);
  };
  function restart() {
    if (ended || !paused || resume.disabled) return;
    paused = false;
    stopping = undefined;
    resume.hidden = true;
    background.hidden = false;
    session = start();
    if (glassesLost) session.device(DeviceConnectType.Disconnected);
  }
  async function pause() {
    if (ended || paused) return;
    paused = true;
    resume.disabled = true;
    label("title", "Ставлю на паузу…");
    pauseScreen();
    const off = await halt();
    if (ended) return;
    if (!off) stopping = undefined;
    label("title", "На паузе");
    label(
      "hint",
      off
        ? "Микрофон выключен. При продолжении начнётся новый разговор."
        : "Передача звука остановлена. Очки не подтвердили отключение микрофона.",
    );
    label("link", "Отключено");
    label("mic", off ? "Выключен" : "Нет подтверждения");
    background.hidden = true;
    resume.disabled = false;
    resume.hidden = false;
  }
  async function end(closePage: boolean) {
    if (ending) return;
    ending = ended = true;
    clearTimeout(click);
    settings.close();
    stop.disabled = true;
    resume.hidden = true;
    void show(" ");
    label("title", "Завершаю…");
    const stopped = await halt();
    const closed = closePage && (await bridge.shutDownPageContainer(0).catch(() => false));
    // A page that is gone has nothing left to retry.
    if (!left && !stopped && !closed && closePage) {
      stopping = undefined;
      label("title", "Проверьте микрофон");
      label("hint", "Остановка не подтверждена. Повторите или закройте Even.");
      stop.textContent = "Повторить остановку";
      ending = false;
      stop.disabled = false;
      return;
    }
    label("title", "Разговор завершён");
    label("hint", "Чтобы начать снова, откройте плагин в Even Hub.");
    label("mic", stopped ? "Выключен" : "Нет подтверждения");
    label("link", "Отключено");
    background.hidden = true;
    if (!left && closePage && !closed) {
      void show(standby("Разговор завершён"));
      label("hint", "Закройте плагин двойным касанием дужки.");
      ending = false;
      stop.textContent = "Закрыть плагин";
      stop.disabled = false;
      return;
    }
    configure = undefined;
    display.stop();
    detach();
  }
  function handle(event: EvenHubEvent) {
    const { sysEvent, textEvent } = event;
    const type =
      sysEvent?.eventType ??
      textEvent?.eventType ??
      ((sysEvent && !sysEvent.imuData) || textEvent ? Event.CLICK_EVENT : undefined);
    if (type === Event.DOUBLE_CLICK_EVENT) void end(true);
    else if (type === Event.SYSTEM_EXIT_EVENT || type === Event.ABNORMAL_EXIT_EVENT)
      void end(false);
    else if (!ended) {
      if (!paused) session.handle(event);
      if (type === Event.CLICK_EVENT && settings.current().tap !== "none") {
        clearTimeout(click);
        click = setTimeout(() => {
          if (ended) return;
          if (settings.current().tap === "pause") {
            if (paused) restart();
            else void pause();
          } else if (!paused && settings.current().tap === "clear") session.clear();
        }, 320);
      }
    }
  }
  const unsubscribe = bridge.onEvenHubEvent(handle);
  let left = false;
  let detached = false;
  function detach() {
    if (detached) return;
    detached = true;
    unsubscribe();
    unsubscribeStatus();
  }
  stop.disabled = false;
  stop.onclick = () => void end(true);
  resume.onclick = restart;
  window.addEventListener(
    "pagehide",
    () => {
      left = true;
      // A close or a stop may still be pending: unsubscribe without waiting for it.
      detach();
      void end(false);
    },
    { once: true },
  );
}

waitForEvenAppBridge()
  .then(run)
  .catch(() => {
    label("title", "Не удалось начать");
    label("hint", "Подключите очки и снова откройте плагин в Even Hub.");
  });
