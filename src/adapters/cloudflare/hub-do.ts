// The hub on Cloudflare: one Durable Object holds the bridge sockets (hibernation API, so an idle socket costs
// nothing). All logic is in core/hub; this file only maps Cloudflare's socket API onto HubSocket.
import { DurableObject } from "cloudflare:workers";
import { verifyBridge } from "../../core/auth/bridge-signature.ts";
import { BridgeService } from "../../core/bridges.ts";
import { HubCore, type HubSocket } from "../../core/hub/hub.ts";
import { KEEPALIVE_PING, KEEPALIVE_PONG } from "../../core/hub/protocol.ts";
import { systemClock, type Hub } from "../../core/ports.ts";
import { SqlBridgeRepository } from "../sql/bridges.ts";
import { SqlRunEventRepository } from "../sql/run-events.ts";
import { SqlRunRepository } from "../sql/runs.ts";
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
    const db = d1Db(env.DB);
    this.core = new HubCore({
      bridges: new BridgeService({ repo: new SqlBridgeRepository(db), clock: systemClock }),
      runs: new SqlRunRepository(db),
      events: new SqlRunEventRepository(db),
      clock: systemClock,
    });
  }

  private sockets(): HubSocket[] {
    return this.ctx.getWebSockets(TAG).filter((w) => w.readyState === WebSocket.OPEN).map(wrap);
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const q = url.searchParams;
    if (url.pathname === "/notify") return json(200, { notified: this.core.notify(this.sockets()) });
    if (url.pathname === "/stop") return json(200, { sent: this.core.stop(this.sockets(), q.get("run") ?? "", q.get("bridge") ?? "") });
    if (url.pathname === "/ended") {
      await this.core.ended(q.get("run") ?? "");
      return json(200, { ok: true });
    }
    if (url.pathname === "/stream") return new Response(this.core.stream(q.get("run") ?? "", Number(q.get("after") ?? 0)));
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

/** The Hub port backed by the hub object. One object ("main") holds every bridge socket and every live stream. */
export function hubPort(ns: DurableObjectNamespace<DalangHub>): Hub {
  const call = (path: string, params: Record<string, string | number> = {}) => {
    const url = new URL(`https://hub${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    return ns.get(ns.idFromName("main")).fetch(url, { method: path === "/stream" ? "GET" : "POST" });
  };
  return {
    async notify() {
      await call("/notify");
    },
    async stop(runId, bridgeId) {
      await call("/stop", { run: runId, bridge: bridgeId });
    },
    async ended(runId) {
      await call("/ended", { run: runId });
    },
    async stream(runId, after) {
      const res = await call("/stream", { run: runId, after });
      if (!res.body) throw new Error("hub stream tanpa body");
      return res.body;
    },
  };
}

/** Hands the bridge's socket upgrade to the hub object. */
export function hubConnect(ns: DurableObjectNamespace<DalangHub>, req: Request): Promise<Response> {
  const url = new URL(req.url);
  url.pathname = "/connect";
  return ns.get(ns.idFromName("main")).fetch(new Request(url, req));
}
