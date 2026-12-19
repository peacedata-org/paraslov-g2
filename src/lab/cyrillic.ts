import { rasterize, showBitmap } from "./bitmap";
import {
  CreateStartUpPageContainer,
  type EvenAppBridge,
  OsEventTypeList as Event,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
} from "@evenrealities/even_hub_sdk";

export const samples = [
  "Анна\nВсё в порядке. Встреча в 15:45.",
  "Сергей\nА если пойдёт дождь?\nЯ возьму зонт.",
  "Анна\nХорошо!",
];

const target = { containerID: 1, containerName: "caption" };
const lines = [
  "Ёжик идёт домой.",
  "Уже светает.",
  "За окном дождь.",
  "Щенок ищет мяч.",
  "Ждём у подъезда.",
  "Чай ещё горячий.",
  "Скоро приеду.",
  "Всё хорошо!",
  "Я вижу радугу.",
  "Ещё чуть-чуть.",
  "Вот и друзья.",
  "До встречи!",
];

export type TestMode = "captions" | "lines" | "sizes";
function numbered(label: string, count: number) {
  return lines
    .slice(0, count)
    .map((text, i) => label + String(i + 1).padStart(2, "0") + "  " + text)
    .join("\n");
}
export const lineSamples = [numbered("А", lines.length), numbered("Б", 8)];
export const sizeSamples = [lineSamples[1], numbered("В", 8), numbered("Г", 6)];
const fontSizes = [0, 28, 36];
export function firstSample(mode: TestMode) {
  return { captions: samples, lines: lineSamples, sizes: sizeSamples }[mode][0];
}

function layout(mode: TestMode, index: number) {
  const captions = mode === "captions";
  const rows = captions
    ? [samples[index]]
    : mode === "lines" && index === 0
      ? [lineSamples[0]]
      : lineSamples[1].split("\n");
  const height = captions ? 128 : 288 / rows.length;
  return {
    containerTotalNum: rows.length,
    textObject: rows.map(
      (content, i) =>
        new TextContainerProperty({
          containerID: target.containerID + i,
          containerName: i === 0 ? target.containerName : "line" + (i + 1),
          xPosition: 16,
          yPosition: captions ? 144 : i * height,
          width: 544,
          height,
          paddingLength: 0,
          content,
          isEventCapture: i === 0 ? 1 : 0,
        }),
    ),
  };
}
const hint = "Tap the temple for the next sample. Double-tap to exit.";
export type Display = Pick<
  EvenAppBridge,
  | "createStartUpPageContainer"
  | "rebuildPageContainer"
  | "textContainerUpgrade"
  | "updateImageRawData"
  | "onEvenHubEvent"
  | "shutDownPageContainer"
>;

export async function runCaptionTest(
  bridge: Display,
  report: (message: string, content?: string) => void,
  mode: TestMode,
  back?: () => void,
) {
  const pages = { captions: samples, lines: lineSamples, sizes: sizeSamples }[mode];
  const result = back
    ? (await bridge.rebuildPageContainer(new RebuildPageContainer(layout(mode, 0))))
      ? StartUpPageCreateResult.success
      : StartUpPageCreateResult.invalid
    : await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(layout(mode, 0)));
  if (result !== StartUpPageCreateResult.success) {
    report(`Even Hub rejected the page (code ${result}).`);
    back?.();
    return;
  }
  const instructions = back ? "Тап: следующий экран · Двойной тап: меню" : hint;
  report(instructions, pages[0]);
  let current = 0;
  let updating = false;
  let closing = false;

  async function display(next: number) {
    const content = pages[next];
    if (mode === "captions") {
      return bridge.textContainerUpgrade(new TextContainerUpgrade({ ...target, content }));
    }
    if (mode === "sizes" && next !== 0) {
      const images = rasterize(content, fontSizes[next]);
      const sent = await showBitmap(bridge, images, current !== 0, () => closing).catch(
        () => false,
      );
      if (!sent && !closing) {
        // A failed tile would otherwise leave a partially blank page.
        const restored = await bridge.rebuildPageContainer(
          new RebuildPageContainer(layout(mode, 0)),
        );
        if (restored) {
          current = 0;
          report("Image failed. Restored native text. Tap to retry.", pages[0]);
          return;
        }
      }
      return sent;
    }
    return bridge.rebuildPageContainer(new RebuildPageContainer(layout(mode, next)));
  }

  const unsubscribe = bridge.onEvenHubEvent(({ textEvent, sysEvent }) => {
    if (closing) return;
    // Even Hub routes text-page taps to sysEvent. Protobuf can omit CLICK_EVENT (0).
    if (!sysEvent && !textEvent) return;
    const type = sysEvent?.eventType ?? textEvent?.eventType ?? Event.CLICK_EVENT;
    if (type === Event.DOUBLE_CLICK_EVENT) {
      closing = true;
      if (back) {
        unsubscribe();
        back();
        return;
      }
      void bridge
        .shutDownPageContainer(0)
        .catch(() => false)
        .then((closed) => {
          if (closed) unsubscribe();
          else {
            closing = false;
            report("Could not exit. Double-tap again.");
          }
        });
    } else if (type === Event.CLICK_EVENT && !updating) {
      updating = true;
      const next = (current + 1) % pages.length;
      const content = pages[next];
      void display(next)
        .catch(() => false)
        .then((accepted) => {
          updating = false;
          if (closing || accepted === undefined) return;
          if (!accepted) {
            report("Update failed. Tap to retry.");
            return;
          }
          current = next;
          report(instructions, content);
        });
    }
  });
}
