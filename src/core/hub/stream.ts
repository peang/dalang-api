import type { RunEnd, RunEvent } from "../event.ts";

const enc = new TextEncoder();

/** One server-sent event. `id` is the run's seq, so a browser's EventSource resumes with Last-Event-ID. */
export function sse(event: string, data: unknown, id?: number): Uint8Array {
  return enc.encode(`${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export const comment = (text: string) => enc.encode(`: ${text}\n\n`);

export const eventFrame = (e: RunEvent) => sse(e.type, { seq: e.seq, ...e.data }, e.seq);
export const endFrame = (end: RunEnd) => sse("end", end);
