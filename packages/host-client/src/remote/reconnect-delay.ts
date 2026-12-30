import type { RemoteClientKind } from "@openducktor/contracts";

const STABLE_MS = 30_000;
const MAX_DELAY_MS = 15_000;
// A VPN can start routing again without a device network change. Give it four
// more short intervals before the normal backoff for a host that stays down.
const MOBILE_LIMITS_MS = [1_000, 2_000, 2_000, 2_000, 2_000, 2_000, 4_000, 8_000];
const DEFAULT_LIMITS_MS = [1_000, 2_000, 4_000, 8_000];

/** A brief connection must not keep an unstable host on the fastest retry interval. */
export const createReconnectDelay = (clientKind: RemoteClientKind) => {
  const limits = clientKind === "mobile" ? MOBILE_LIMITS_MS : DEFAULT_LIMITS_MS;
  let failures = 0;
  let connectedAt: number | undefined;
  return {
    connected() {
      connectedAt = Date.now();
    },
    reset() {
      connectedAt = undefined;
      failures = 0;
    },
    next() {
      const lostSession = connectedAt !== undefined;
      if (connectedAt !== undefined && Date.now() - connectedAt >= STABLE_MS) failures = 0;
      connectedAt = undefined;
      const attempt = failures++;
      if (attempt === 0) return lostSession ? Math.round(125 + Math.random() * 125) : 500;
      const ceiling = limits[attempt - 1] ?? MAX_DELAY_MS;
      return Math.round(ceiling * (0.75 + 0.25 * Math.random()));
    },
  };
};
