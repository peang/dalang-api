// The hub on Node: a `ws` server on the same HTTP server. Same HubCore as the Durable Object.
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { verifyBridge } from "../../core/auth/bridge-signature.ts";
import { HubCore, type HubSocket } from "../../core/hub/hub.ts";
import { KEEPALIVE_PING, KEEPALIVE_PONG } from "../../core/hub/protocol.ts";
import type { BridgeNotifier, Clock } from "../../core/ports.ts";

export interface NodeHub extends BridgeNotifier {
  /** Sockets currently open. For status and tests. */
  size(): number;
  close(): void;
}

export function attachHub(server: Server, opts: { path: string; core: HubCore; publicKey: string | undefined; clock: Clock }): NodeHub {
  const wss = new WebSocketServer({ noServer: true });
  const sockets = new Map<WebSocket, HubSocket>();

  const wrap = (ws: WebSocket): HubSocket => {
    let tag: ReturnType<HubSocket["getTag"]> = null;
    return {
      send: (f) => ws.send(f),
      close: (code, reason) => ws.close(code, reason),
      getTag: () => tag,
      setTag: (t) => {
        tag = t;
      },
    };
  };

  const refuse = (socket: Duplex, status: number, text: string) => {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (new URL(req.url ?? "/", "http://x").pathname !== opts.path) return refuse(socket, 404, "Not Found");
    if (!opts.publicKey) return refuse(socket, 503, "Service Unavailable");
    void verifyBridge(opts.publicKey, req.headers.authorization, Math.floor(opts.clock.now() / 1000)).then((ok) => {
      if (!ok) return refuse(socket, 401, "Unauthorized");
      wss.handleUpgrade(req, socket, head, (ws) => {
        const hs = wrap(ws);
        sockets.set(ws, hs);
        ws.on("message", (data) => {
          const text = data.toString();
          if (text === KEEPALIVE_PING) return ws.send(KEEPALIVE_PONG);
          void opts.core.onMessage(hs, [...sockets.values()], text).catch((err) => console.error("hub message", err));
        });
        ws.on("close", () => sockets.delete(ws));
        ws.on("error", () => sockets.delete(ws));
      });
    });
  });

  return {
    async notify() {
      opts.core.notify([...sockets.values()]);
    },
    size: () => sockets.size,
    close: () => {
      for (const ws of sockets.keys()) ws.terminate();
      wss.close();
    },
  };
}
