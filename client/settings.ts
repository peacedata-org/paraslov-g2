import type { EvenAppBridge } from "@evenrealities/even_hub_sdk";
import { defaults, preferences, type Preferences } from "../src/lab/preferences";
import { latest } from "../src/lab/latest";
import { LiveConversation } from "../src/lab/liveConversation";

export const storageKey = "paraslov.display.v1";
export type StorageBridge = Pick<EvenAppBridge, "getLocalStorage" | "setLocalStorage">;

export function sampleLines(settings: Preferences) {
  const sample = [
    "Пойдём через парк?",
    "Давай. Мы успеем?",
    "До поезда ещё сорок минут.",
    "Тогда зайдём за кофе.",
  ].map((text, i) => ({
    speakerName: i === 1 ? "Я" : "",
    speaker: {
      kind: i === 1 ? ("self" as const) : ("voice" as const),
      id: i === 2 ? "b" : "a",
      icon: i === 2 ? 4 : 0,
    },
    direction: i === 2 ? -37 : 37,
    text,
    isFinal: true,
    overlap: false,
    uncertain: false,
    speakerChange: false,
  }));
  return new LiveConversation().update(sample, settings).split("\n").filter(Boolean);
}

export function setupSettings(onChange: (p: Preferences) => void) {
  const get = (id: string) => document.getElementById(id)!;
  const form = document.querySelector<HTMLFormElement>("#prefs")!;
  const home = get("home"),
    panel = get("settings"),
    preview = get("sample"),
    notice = get("notice");
  let settings = { ...defaults };
  let opener = get("open");
  let storage: StorageBridge | undefined;
  let edited = false;
  function warn(text: string) {
    notice.textContent = text;
    notice.hidden = !text;
  }
  const save = latest<Preferences>(
    async (value) => {
      if (!storage || !(await storage.setLocalStorage(storageKey, JSON.stringify(value))))
        throw new Error("save");
      warn("");
    },
    () => warn("Изменения действуют сейчас, но не сохранились в Even."),
  );

  function sync() {
    for (const field of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
      "input,select",
    )) {
      const value = settings[field.name as keyof Preferences];
      if (field instanceof HTMLSelectElement) field.value = String(value);
      else field.checked = field.type === "radio" ? field.value === String(value) : Boolean(value);
    }
    preview.style.borderColor = settings.frame ? "" : "transparent";
    preview.style.opacity = String(0.36 + 0.16 * settings.brightness);
    preview.replaceChildren(
      ...sampleLines(settings).map((line) => {
        const [tag, text] = line.split("\t");
        const row = document.createElement("div"),
          speaker = document.createElement("span");
        const face = tag.slice(2, -1);
        const side = face.startsWith("<< ") ? "<<" : face.endsWith(" >>") ? ">>" : "  ";
        speaker.textContent = face.replace(/^<< | >>$/gu, "") + side;
        speaker.classList.toggle("active", settings.marker && tag.startsWith("› "));
        row.append(speaker, text);
        return row;
      }),
    );
    get("tapNote").hidden = settings.tap !== "pause";
    const tap =
      settings.tap === "pause"
        ? "Одно касание — пауза. "
        : settings.tap === "clear"
          ? "Одно касание — очистка экрана. "
          : "";
    get("gesture").textContent = tap + "Двойное касание дужки — выход.";
    document.querySelector<HTMLButtonElement>("#reset")!.disabled =
      JSON.stringify(settings) === JSON.stringify(defaults);
  }
  function apply(next: Preferences) {
    edited = true;
    settings = next;
    sync();
    onChange(settings);
    save.post(settings);
  }
  form.onchange = (event) => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement)) return;
    const value =
      field instanceof HTMLInputElement && field.type === "checkbox"
        ? field.checked
        : typeof defaults[field.name as keyof Preferences] === "number"
          ? Number(field.value)
          : field.value;
    apply(preferences({ ...settings, [field.name]: value }));
  };
  get("reset").onclick = () => apply({ ...defaults });
  for (const id of ["options", "open"])
    get(id).onclick = () => {
      opener = get(id);
      home.hidden = true;
      panel.hidden = false;
      window.scrollTo(0, 0);
      get("back").focus({ preventScroll: true });
    };
  function close() {
    panel.hidden = true;
    home.hidden = false;
    window.scrollTo(0, 0);
    opener.focus({ preventScroll: true });
  }
  get("back").onclick = close;
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) close();
  });
  sync();
  return {
    current: () => settings,
    close: () => {
      if (!panel.hidden) close();
    },
    async connect(bridge: StorageBridge) {
      storage = bridge;
      if (edited) {
        save.post(settings);
        return;
      }
      try {
        const raw = await bridge.getLocalStorage(storageKey);
        if (edited || !raw) return;
        settings = preferences(JSON.parse(raw));
        sync();
        onChange(settings);
      } catch {
        if (!edited) warn("Не удалось прочитать настройки. Используются исходные значения.");
      }
    },
  };
}
