import {
  HOST_CHANNEL_HEARTBEAT_INTERVAL_MS,
  HOST_CHANNEL_SILENCE_LIMIT_MS,
} from "@openducktor/contracts";
import { remoteError } from "./transport";

const UNANSWERED_MS = 1_000;
const MIN_IDLE_RESUME_MS = 350;
const MAX_IDLE_RESUME_MS = 700;
const ACTIVE_RESUME_MS = 1_500;
const BUSY_TIMEOUT_MS = 5_000;
const HEARTBEAT_GRACE_MS = 2_000;
// A probe queues behind an inline upload. Give large requests the normal silence budget.
const BULK_BYTES = 256 * 1024;

/** Each admitted channel owns its checks. Only a reply to the current probe proves a round trip. */
export const createChannelHealth = (
  lifetime: AbortSignal,
  probe: ((signal: AbortSignal) => Promise<void>) | null,
  hasPartialResult: () => boolean,
  onFailure: (cause: unknown, resuming: boolean) => void,
) => {
  const openedAt = Date.now();
  let lastFrame = openedAt;
  let roundTripMs: number | undefined;
  let unanswered: ReturnType<typeof setTimeout> | undefined;
  let bulk = 0;
  let inFlight = 0;
  let pending: { signal: AbortSignal; result: Promise<boolean> } | undefined;
  let automatic: AbortController | undefined;
  let heartbeat: (() => void) | undefined;

  const clearWatch = () => {
    clearTimeout(unanswered);
    unanswered = undefined;
  };
  lifetime.addEventListener("abort", clearWatch, { once: true });

  const waitForHeartbeat = (signal: AbortSignal): Promise<boolean> =>
    new Promise((resolve) => {
      const remaining = lastFrame + HOST_CHANNEL_HEARTBEAT_INTERVAL_MS - Date.now();
      const finish = (alive: boolean) => {
        clearTimeout(timer);
        lifetime.removeEventListener("abort", ended);
        signal.removeEventListener("abort", ended);
        heartbeat = undefined;
        resolve(alive);
      };
      const ended = () => finish(false);
      const timer = setTimeout(ended, Math.max(0, remaining) + HEARTBEAT_GRACE_MS);
      lifetime.addEventListener("abort", ended, { once: true });
      signal.addEventListener("abort", ended, { once: true });
      heartbeat = () => finish(true);
    });

  const check = (signal: AbortSignal, reason: "resume" | "unanswered") => {
    if (lifetime.aborted || signal.aborted) return Promise.resolve(false);
    if (pending && !pending.signal.aborted) return pending.result;
    clearWatch();
    const run = async () => {
      if (!probe) return waitForHeartbeat(signal);
      const resuming = reason === "resume";
      // The first frame includes the socket upgrade. A later successful probe
      // gives a better estimate. Leave room for jitter when the radio wakes.
      const idleTimeout = Math.min(
        MAX_IDLE_RESUME_MS,
        Math.max(MIN_IDLE_RESUME_MS, 3 * (roundTripMs ?? MAX_IDLE_RESUME_MS)),
      );
      const resumeTimeout = inFlight ? ACTIVE_RESUME_MS : idleTimeout;
      const timeout = resuming ? resumeTimeout : BUSY_TIMEOUT_MS;
      const fail = () => {
        if (!signal.aborted && !lifetime.aborted)
          onFailure(
            remoteError(
              "transport_failure",
              "The host did not answer the channel check.",
              "Check the network and the connection to the host.",
            ),
            resuming,
          );
      };
      // A multipart reply can start after the probe. Its next part can queue ahead
      // of the probe reply. Keep the same upper bound as for a large upload.
      let timer = bulk
        ? setTimeout(fail, HOST_CHANNEL_SILENCE_LIMIT_MS)
        : setTimeout(() => {
            if (hasPartialResult() || bulk)
              timer = setTimeout(fail, HOST_CHANNEL_SILENCE_LIMIT_MS - timeout);
            else fail();
          }, timeout);
      try {
        const sentAt = Date.now();
        await probe(signal);
        if (signal.aborted || lifetime.aborted) return false;
        roundTripMs = Date.now() - sentAt;
        return true;
      } catch (cause) {
        if (!signal.aborted && !lifetime.aborted) onFailure(cause, resuming);
        return false;
      } finally {
        clearTimeout(timer);
      }
    };
    const result = run().finally(() => {
      if (pending?.signal === signal) pending = undefined;
      if (automatic?.signal === signal) automatic = undefined;
    });
    pending = { signal, result };
    return result;
  };

  return {
    sent(bytes: number) {
      if (!probe) return undefined;
      inFlight++;
      if (bytes >= BULK_BYTES) {
        bulk++;
        clearWatch();
        return () => {
          inFlight--;
          bulk--;
        };
      }
      if (!bulk && unanswered === undefined && !pending) {
        unanswered = setTimeout(() => {
          automatic = new AbortController();
          void check(automatic.signal, "unanswered");
        }, UNANSWERED_MS);
      }
      return () => {
        inFlight--;
      };
    },
    received() {
      lastFrame = Date.now();
      roundTripMs ??= lastFrame - openedAt;
      clearWatch();
      heartbeat?.();
    },
    confirm(signal?: AbortSignal) {
      // A probe that predates the wake could already have a reply in the device queue.
      if (signal) automatic?.abort();
      return check(signal ?? lifetime, "resume");
    },
  };
};
