import { waitForEvenAppBridge } from "@evenrealities/even_hub_sdk";
import { runCaptionTest, firstSample } from "./lab/cyrillic";
import { startLab } from "./lab/lab";
import { inactiveParasloyStatus, type ParasloyStatus } from "./lab/parasloy";
import { glassesLabel, parasloyLabel } from "./lab/status";

const status = document.querySelector("output")!;
const preview = document.querySelector("#caption")!;
const glassesStatus = document.querySelector("#glasses-status")!;
const microphoneStatus = document.querySelector("#microphone-status")!;
const parasloyStatus = document.querySelector("#parasloy-status")!;
const hint = document.querySelector<HTMLElement>("#connection-hint")!;
function updateParasloy(value: ParasloyStatus) {
  microphoneStatus.textContent = value.framesPerSecond
    ? `идёт звук: ${value.framesPerSecond} кадров/с`
    : "нет звука";
  parasloyStatus.textContent = parasloyLabel(value);
  hint.hidden = value.connection === "connected";
}
updateParasloy(inactiveParasloyStatus());
const test = new URLSearchParams(location.search).get("test");
const legacy = test === "captions" || test === "lines" || test === "sizes" ? test : null;
if (legacy) preview.textContent = firstSample(legacy);
function report(message: string, content?: string) {
  status.textContent = message;
  if (content !== undefined) preview.textContent = content;
}

waitForEvenAppBridge()
  .then((bridge) => {
    // Subscribe before the initial query and do not let an older query overwrite an event.
    let receivedStatus = false;
    bridge.onDeviceStatusChanged((device) => {
      receivedStatus = true;
      glassesStatus.textContent = glassesLabel(device.connectType);
    });
    void bridge
      .getDeviceInfo()
      .then((device) => {
        if (!receivedStatus) glassesStatus.textContent = glassesLabel(device?.status?.connectType);
      })
      .catch(() => {});
    return legacy
      ? runCaptionTest(bridge, report, legacy)
      : startLab(bridge, report, updateParasloy);
  })
  .catch(() => report("Проверь подключение очков и перезапусти пробу в Even Hub."));
