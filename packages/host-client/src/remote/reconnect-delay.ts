const STABLE_MS = 30_000;
const MAX_DELAY_MS = 15_000;

/** A brief connection must not keep an unstable host on the fastest retry interval. */
export const createReconnectDelay = () => {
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
      const ceiling = Math.min(500 * 2 ** attempt, MAX_DELAY_MS);
      return Math.round(ceiling * (0.75 + 0.25 * Math.random()));
    },
  };
};
