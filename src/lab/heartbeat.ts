import { RECORDER_URL } from "./recorder";

// Diagnostics only: no audio or other sensor data is sent on this connection.
export function startHeartbeat(menuState: () => string, changed: () => void) {
  let socket: WebSocket | undefined;
  let closed = false;
  let connectingSince = 0;
  let status = "соединение";
  const started = performance.now();
  const setStatus = (next: string) => {
    if (status !== next) {
      status = next;
      changed();
    }
  };
  function connect() {
    if (closed || typeof WebSocket === "undefined") return;
    try {
      const ws = new WebSocket(RECORDER_URL.replace("/rec/v1", "/ping/v1"));
      socket = ws;
      connectingSince = performance.now();
      ws.onopen = () => {
        if (!closed && socket === ws) setStatus("связь");
      };
      ws.onerror = () => {
        if (!closed && socket === ws) {
          setStatus("нет связи");
          ws.close();
        }
      };
      ws.onclose = () => {
        if (socket === ws) {
          socket = undefined;
          if (!closed) setStatus("нет связи");
        }
      };
    } catch {
      setStatus("нет связи");
    }
  }
  connect();
  const timer = setInterval(() => {
    if (
      socket?.readyState === WebSocket.CONNECTING &&
      performance.now() - connectingSince >= 10000
    ) {
      const stale = socket;
      socket = undefined;
      stale.close();
      setStatus("нет связи");
    }
    if (!socket) connect();
    if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < 1024) {
      try {
        socket.send(
          JSON.stringify({
            uptime: Math.floor((performance.now() - started) / 1000),
            visibilityState: typeof document === "undefined" ? "unknown" : document.visibilityState,
            menuState: menuState(),
          }),
        );
      } catch {
        socket.close();
      }
    }
  }, 5000);
  return {
    status: () => status,
    close() {
      closed = true;
      clearInterval(timer);
      socket?.close();
      socket = undefined;
    },
  };
}
