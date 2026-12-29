import type { TerminalFrameScheduler } from "@openducktor/frontend-core/terminals/terminal-viewport-policy";

/** A display frame clock that a test advances by hand. */
export const createManualFrames = (): TerminalFrameScheduler & {
  pending(): number;
  run(): void;
} => {
  const callbacks = new Map<number, (time: number) => void>();
  let nextId = 1;
  return {
    requestFrame: (callback) => {
      callbacks.set(nextId, callback);
      return nextId++;
    },
    cancelFrame: (id) => {
      callbacks.delete(id);
    },
    pending: () => callbacks.size,
    run: () => {
      const due = [...callbacks.values()];
      callbacks.clear();
      for (const callback of due) callback(16);
    },
  };
};
