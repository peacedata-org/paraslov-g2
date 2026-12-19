import { TextContainerProperty, TextContainerUpgrade } from "@evenrealities/even_hub_sdk";

export const TILES_PER_PAGE = 6;
export type MenuItem = readonly [string, string];
export type TileSnapshot = {
  items: readonly MenuItem[];
  selected: number;
  heartbeat: string;
  group: string;
};

const icons: Record<string, string> = {
  conversation: "[ ... ]",
  glasses: "(( o ))",
  direction: "< + >",
  phone: "[ TEL ]",
  rec: "● REC",
  recphone: "● TEL",
  bridge: "< - >",
  legacy: "[ + ]",
  imu: "< x >",
  sizes: "A Б C",
  lines: "≡ ≡",
  captions: "[ ... ]",
  ruler: "|---|",
  frame: "[   ]",
  smiles: "☺ ♥",
};
const labels: Record<string, string> = {
  glasses: "Микрофон G2",
  phone: "Микр. телефона",
  rec: "Запись G2",
  recphone: "Запись телефона",
  bridge: "Пара слов",
  legacy: "Старые пробы",
};
const tileTarget = (slot: number) => ({ containerID: slot + 10, containerName: `tile-${slot}` });
const footerTarget = { containerID: 16, containerName: "tile-status" };
export const tilePageIndex = (selected: number) => Math.floor(selected / TILES_PER_PAGE);
export function tileContent(item: MenuItem, selected: boolean) {
  return `${selected ? "▶" : " "}  ${icons[item[0]] ?? "[ + ]"}\n\n${labels[item[0]] ?? item[1]}`;
}
export function footerContent(s: TileSnapshot) {
  return `${tilePageIndex(s.selected) + 1}/${Math.ceil(s.items.length / TILES_PER_PAGE)}  ·  Пульс: ${s.heartbeat}`;
}
export function tilePage(s: TileSnapshot) {
  const start = tilePageIndex(s.selected) * TILES_PER_PAGE;
  const items = s.items.slice(start, start + TILES_PER_PAGE);
  const textObject = items.map(
    (item, slot) =>
      new TextContainerProperty({
        ...tileTarget(slot),
        xPosition: 6 + (slot % 3) * 190,
        yPosition: 4 + Math.floor(slot / 3) * 119,
        width: 184,
        height: 113,
        borderWidth: 1,
        borderColor: 1,
        paddingLength: 4,
        content: tileContent(item, start + slot === s.selected),
        textColor: start + slot === s.selected ? 4 : 2,
        isEventCapture: slot === 0 ? 1 : 0,
      }),
  );
  textObject.push(
    new TextContainerProperty({
      ...footerTarget,
      xPosition: 8,
      yPosition: 246,
      width: 560,
      height: 38,
      content: footerContent(s),
      isEventCapture: 0,
    }),
  );
  return { containerTotalNum: textObject.length, textObject };
}
export function tileUpdates(previous: TileSnapshot, next: TileSnapshot) {
  const updates: TextContainerUpgrade[] = [];
  const start = tilePageIndex(next.selected) * TILES_PER_PAGE;
  if (previous.selected !== next.selected) {
    for (const index of [previous.selected, next.selected]) {
      const slot = index - start;
      updates.push(
        new TextContainerUpgrade({
          ...tileTarget(slot),
          content: tileContent(next.items[index], index === next.selected),
          textColor: index === next.selected ? 4 : 2,
        }),
      );
    }
  }
  if (footerContent(previous) !== footerContent(next))
    updates.push(new TextContainerUpgrade({ ...footerTarget, content: footerContent(next) }));
  return updates;
}
