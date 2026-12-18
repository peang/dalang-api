// The hub on Cloudflare: one Durable Object holds the bridge sockets (hibernation API, so an idle socket costs
// nothing). All logic is in core/hub; this file only maps Cloudflare's socket API onto HubSocket.
import { DurableObject } from "cloudflare:workers";
import { verifyBridge } from "../../core/auth/bridge-signature.ts";
import { BridgeService } from "../../core/bridges.ts";
import { HubCore, type HubSocket } from "../../core/hub/hub.ts";
import { KEEPALIVE_PING, KEEPALIVE_PONG } from "../../core/hub/protocol.ts";
import { systemClock } from "../../core/ports.ts";
import { SqlBridgeRepository } from "../sql/bridges.ts";
import { d1Db } from "./d1.ts";

export interface HubEnv {
  DB: D1Database;
  DALANG_BRIDGE_PUBLIC_KEY?: string;
}

const TAG = "bridge";
const json = (status: number, body: unknown) => Response.json(body, { status });

function wrap(ws: WebSocket): HubSocket {
  return {
    send: (f) => ws.send(f),
    close: (code, reason) => {
      try {
        ws.close(code, reason);
      } catch {
        /* already closed */
      }
    },
    getTag: () => (ws.deserializeAttachment() as ReturnType<HubSocket["getTag"]>) ?? null,
    setTag: (t) => ws.serializeAttachment(t),
  };
}

export class DalangHub extends DurableObject<HubEnv> {
  private readonly core: HubCore;

  constructor(ctx: DurableObjectState, env: HubEnv) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(KEEPALIVE_PING, KEEPALIVE_PONG));
    this.core = new HubCore({ bridges: new BridgeService({ repo: new SqlBridgeRepository(d1Db(env.DB)), clock: systemClock }) });
  }

  private sockets(): HubSocket[] {
    return this.ctx.getWebSockets(TAG).filter((w) => w.readyState === WebSocket.OPEN).map(wrap);
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/notify") return json(200, { notified: this.core.notify(this.sockets()) });
    if (url.pathname === "/connect") return this.accept(req);
    return json(404, { error: { code: "not_found", message: "hub route gak ada" } });
  }

  private async accept(req: Request): Promise<Response> {
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") return json(426, { error: { code: "invalid", message: "websocket only" } });
    const key = this.env.DALANG_BRIDGE_PUBLIC_KEY;
    if (!key) return json(503, { error: { code: "disabled", message: "DALANG_BRIDGE_PUBLIC_KEY belum diisi" } });
    if (!(await verifyBridge(key, req.headers.get("authorization"), Math.floor(Date.now() / 1000)))) {
      return json(401, { error: { code: "unauthorized", message: "Tanda tangan bridge salah atau kedaluwarsa" } });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [TAG]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    const all = this.ctx.getWebSockets(TAG).map(wrap);
    await this.core.onMessage(wrap(ws), all, message);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      /* already closed */
    }
  }
}

/** BridgeNotifier backed by the hub object: the Worker pokes it after a run is queued or a slot frees up. */
export function hubNotifier(ns: DurableObjectNamespace<DalangHub>) {
  return {
    async notify() {
      await ns.get(ns.idFromName("main")).fetch("https://hub/notify", { method: "POST" });
    },
  };
}

/** Hands the bridge's socket upgrade to the hub object. */
export function hubConnect(ns: DurableObjectNamespace<DalangHub>, req: Request): Promise<Response> {
  const url = new URL(req.url);
  url.pathname = "/connect";
  return ns.get(ns.idFromName("main")).fetch(new Request(url, req));
}
