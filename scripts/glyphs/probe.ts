import {
  CreateStartUpPageContainer,
  RebuildPageContainer,
  TextContainerProperty,
  waitForEvenAppBridge,
} from "@evenrealities/even_hub_sdk";

const bridge = await waitForEvenAppBridge();
const socket = new WebSocket("ws://127.0.0.1:19899");
let started = false;
socket.onmessage = async (event) => {
  try {
    const glyphs: string[] = JSON.parse(event.data);
    const page = {
      containerTotalNum: 8,
      textObject: Array.from(
        { length: 8 },
        (_, i) =>
          new TextContainerProperty({
            containerID: i + 1,
            containerName: `glyph${i}`,
            content: glyphs[i] || " ",
            xPosition: (i % 4) * 140,
            yPosition: Math.floor(i / 4) * 100,
            width: 130,
            height: 90,
            paddingLength: 0,
            isEventCapture: i === 0 ? 1 : 0,
          }),
      ),
    };
    const result = started
      ? await bridge.rebuildPageContainer(new RebuildPageContainer(page))
      : await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page));
    started = true;
    socket.send(JSON.stringify({ result }));
  } catch (error) {
    socket.send(JSON.stringify({ error: String(error) }));
  }
};
