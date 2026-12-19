import { DeviceConnectType } from "@evenrealities/even_hub_sdk";
import type { ParasloyStatus } from "./parasloy";

export function glassesLabel(connection: DeviceConnectType | undefined): string {
  if (connection === DeviceConnectType.Connected) return "подключены";
  if (
    connection === DeviceConnectType.Disconnected ||
    connection === DeviceConnectType.ConnectionFailed
  )
    return "не подключены";
  return "неизвестно";
}

export function parasloyLabel(status: ParasloyStatus): string {
  if (status.connection === "connected") return "связь есть";
  if (status.connection === "connecting") return "подключение…";
  if (status.connection === "retry") return `нет связи — повтор через ${status.retrySeconds} с`;
  return "нет связи";
}
