import {
  CreateStartUpPageContainer,
  OsEventTypeList,
  TextContainerProperty,
  StartUpPageCreateResult,
  waitForEvenAppBridge,
} from "@evenrealities/even_hub_sdk";

const status = document.querySelector("output")!;

async function showCaption() {
  const bridge = await waitForEvenAppBridge();
  const result = await bridge.createStartUpPageContainer(
    new CreateStartUpPageContainer({
      containerTotalNum: 1,
      textObject: [
        new TextContainerProperty({
          containerID: 1,
          containerName: "caption",
          xPosition: 16,
          yPosition: 144,
          width: 544,
          height: 128,
          content: document.querySelector("#caption")!.textContent!,
          isEventCapture: 1,
        }),
      ],
    }),
  );
  if (result !== StartUpPageCreateResult.success) {
    status.textContent = `Even Hub rejected the page (code ${result}).`;
    return;
  }
  status.textContent = "Sample sent. Double-tap the temple to exit.";
  bridge.onEvenHubEvent(({ textEvent, sysEvent }) => {
    if ((textEvent?.eventType ?? sysEvent?.eventType) === OsEventTypeList.DOUBLE_CLICK_EVENT) {
      void bridge.shutDownPageContainer(0);
    }
  });
}

showCaption().catch(() => {
  status.textContent = "Could not display the sample. Check the connection in Even Hub.";
});
