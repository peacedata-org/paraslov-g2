import { expect, test } from "vite-plus/test";
import { DeviceConnectType } from "@evenrealities/even_hub_sdk";
import { glassesLabel, parasloyLabel } from "./status";

test("device states do not confuse unknown or connecting with disconnected", () => {
  expect(glassesLabel(DeviceConnectType.Connected)).toBe("подключены");
  expect(glassesLabel(DeviceConnectType.Disconnected)).toBe("не подключены");
  expect(glassesLabel(DeviceConnectType.ConnectionFailed)).toBe("не подключены");
  expect(glassesLabel(DeviceConnectType.Connecting)).toBe("неизвестно");
  expect(glassesLabel(undefined)).toBe("неизвестно");
});

test("service connection labels include retry countdown", () => {
  const state = { connection: "retry" as const, retrySeconds: 4, framesPerSecond: 0 };
  expect(parasloyLabel(state)).toBe("нет связи — повтор через 4 с");
  expect(parasloyLabel({ ...state, connection: "connected" })).toBe("связь есть");
  expect(parasloyLabel({ ...state, connection: "connecting" })).toBe("подключение…");
  expect(parasloyLabel({ ...state, connection: "inactive" })).toBe("нет связи");
});
