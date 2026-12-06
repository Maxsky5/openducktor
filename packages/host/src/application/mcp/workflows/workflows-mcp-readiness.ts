/** A watch on the `openducktor_workflows` server of one caller binding. */
export type WorkflowsMcpReadinessWatch = {
  /** Waits until the server reports ready. It gives `false` when the deadline comes first. */
  readonly wait: (deadlineMs: number) => Promise<boolean>;
  /** Stops the watch. Call it when the session activation no longer waits. */
  readonly release: () => void;
};

/**
 * The `openducktor_workflows` servers that reported ready, by the caller binding of their session
 * activation. A runtime that starts the server with the session but reports no server status
 * (Antigravity) waits here for the connected call of the server before it admits the session.
 * The server sends that call after the runtime finished the MCP initialization with it.
 */
export type WorkflowsMcpReadiness = {
  /**
   * Records the connected call of the server of a watched binding. Other bindings change nothing.
   */
  readonly markReady: (callerBindingId: string) => void;
  /**
   * Watches a caller binding. Call it before the runtime gets the binding, so that a connected
   * call that comes before the wait starts still counts.
   */
  readonly watch: (callerBindingId: string) => WorkflowsMcpReadinessWatch;
};

export const createWorkflowsMcpReadiness = (): WorkflowsMcpReadiness => {
  const watched = new Map<string, () => void>();
  return {
    markReady: (callerBindingId) => watched.get(callerBindingId)?.(),
    watch: (callerBindingId) => {
      const ready = Promise.withResolvers<void>();
      watched.set(callerBindingId, ready.resolve);
      return {
        wait: async (deadlineMs) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const deadline = new Promise<false>((resolve) => {
            timer = setTimeout(() => resolve(false), deadlineMs);
          });
          try {
            return await Promise.race([ready.promise.then(() => true), deadline]);
          } finally {
            clearTimeout(timer);
          }
        },
        release: () => {
          watched.delete(callerBindingId);
        },
      };
    },
  };
};
