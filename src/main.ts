import {
  CreateStartUpPageContainer,
  OsEventTypeList,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
  type EvenAppBridge,
} from "@evenrealities/even_hub_sdk";

type CaptionRow = {
  turnId: string;
  speakerName?: string | null;
  text: string;
  isFinal?: boolean;
};

type CaptionSnapshot = {
  version: number;
  captions: CaptionRow[];
};

const WS_URL = new URLSearchParams(location.search).get("ws") ?? "ws://127.0.0.1:17834";
const captionEl = document.querySelector<HTMLElement>("#caption")!;
const statusEl = document.querySelector<HTMLElement>("output")!;

let bridge: EvenAppBridge | null = null;
let lastSent = "";
let pendingText: string | null = null;
let flushing = false;

function formatCaptions(rows: CaptionRow[]): string {
  const tail = rows.filter((r) => r.text.trim().length > 0).slice(-3);
  if (tail.length === 0) return "Ожидание речи…";
  return tail.map((r) => (r.speakerName ? `${r.speakerName}\n${r.text}` : r.text)).join("\n\n");
}

async function pushToGlasses(text: string): Promise<void> {
  captionEl.textContent = text;
  if (!bridge || text === lastSent) return;
  pendingText = text;
  if (flushing) return;
  flushing = true;
  try {
    while (pendingText !== null) {
      const next = pendingText;
      pendingText = null;
      if (next === lastSent) continue;
      await bridge.textContainerUpgrade(
        new TextContainerUpgrade({
          containerID: 1,
          containerName: "caption",
          contentOffset: 0,
          contentLength: next.length,
          content: next,
        }),
      );
      lastSent = next;
    }
  } finally {
    flushing = false;
  }
}

function connectCaptions(): void {
  const ws = new WebSocket(WS_URL);
  ws.addEventListener("open", () => {
    statusEl.textContent = `Connected to ${WS_URL}`;
  });
  ws.addEventListener("message", (event) => {
    try {
      const data = JSON.parse(String(event.data)) as CaptionSnapshot;
      if (Array.isArray(data.captions)) {
        void pushToGlasses(formatCaptions(data.captions));
      }
    } catch {
      // Ignore malformed frames
    }
  });
  ws.addEventListener("close", () => {
    statusEl.textContent = `Waiting for ${WS_URL}…`;
    window.setTimeout(connectCaptions, 1500);
  });
  ws.addEventListener("error", () => {
    ws.close();
  });
}

async function initGlasses(): Promise<void> {
  const b = await waitForEvenAppBridge();
  const initial = captionEl.textContent ?? "Ожидание речи…";
  const result = await b.createStartUpPageContainer(
    new CreateStartUpPageContainer({
      containerTotalNum: 1,
      textObject: [
        new TextContainerProperty({
          containerID: 1,
          containerName: "caption",
          xPosition: 16,
          yPosition: 24,
          width: 544,
          height: 240,
          content: initial,
          isEventCapture: 1,
        }),
      ],
    }),
  );
  if (result !== StartUpPageCreateResult.success) {
    statusEl.textContent = `Even Hub rejected the page (code ${result}).`;
    return;
  }
  bridge = b;
  lastSent = initial;
  b.onEvenHubEvent(({ textEvent, sysEvent }) => {
    if ((textEvent?.eventType ?? sysEvent?.eventType) === OsEventTypeList.DOUBLE_CLICK_EVENT) {
      void b.shutDownPageContainer(0);
    }
  });
  if (captionEl.textContent && captionEl.textContent !== lastSent) {
    void pushToGlasses(captionEl.textContent);
  }
}

connectCaptions();
initGlasses().catch(() => {
  statusEl.textContent = `Browser preview mode (${WS_URL}). Open in Even Hub Simulator for glasses display.`;
});
