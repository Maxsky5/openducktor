import type { CodexAppServerStreamEvent } from "../../ports/codex-app-server-port";
import { HostInvariantError } from "../../effect/host-errors";

export const createCodexLiveSessionEventHub = (runtimeId: string) => {
  let listener: ((event: CodexAppServerStreamEvent) => void) | null = null;
  return {
    subscribe(nextListener: (event: CodexAppServerStreamEvent) => void): () => void {
      if (listener) {
        throw new HostInvariantError({
          invariant: "codex-live-session.event-hub.single-subscriber",
          message: `Codex runtime '${runtimeId}' already has a live event subscriber.`,
          details: { runtimeId },
        });
      }
      listener = nextListener;
      return () => {
        if (listener === nextListener) {
          listener = null;
        }
      };
    },
    emit(event: CodexAppServerStreamEvent): void {
      if (!listener) {
        throw new HostInvariantError({
          invariant: "codex-live-session.event-hub.observer-ready",
          message: `Codex runtime '${runtimeId}' emitted an event before observation was prepared.`,
          details: { runtimeId },
        });
      }
      listener(event);
    },
  };
};
