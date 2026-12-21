import { BroadcastChannel as NodeBroadcastChannel } from "node:worker_threads";

// In Vitest's vmThreads pool, happy-dom VM contexts omit global BroadcastChannel,
// which MSW evaluates at module load (msw/lib/_chunks/ws.js).
if (typeof globalThis.BroadcastChannel === "undefined") {
  globalThis.BroadcastChannel =
    NodeBroadcastChannel as unknown as typeof BroadcastChannel;
}
