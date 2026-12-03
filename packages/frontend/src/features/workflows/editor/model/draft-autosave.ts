import type { WorkflowDocument } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";

export type SaveStatus =
  | { readonly status: "saved" }
  | { readonly status: "saving" }
  | { readonly status: "failed"; readonly message: string };

export type DraftAutosave = {
  /**
   * Saves the document after a pause in the edits, so a run of keystrokes makes one save. The
   * status shows Saving from the first edit, so Publish and Discard wait for the save.
   */
  push(document: WorkflowDocument): void;
  /** Starts the save of the waiting document now, such as when the user leaves the editor. */
  flush(): void;
  /** Saves the document of the failed save again. */
  retry(): void;
  /**
   * Stops new saves, such as while the host has a newer draft. A running save ends. Edits wait
   * until `resume`.
   */
  pause(): void;
  resume(): void;
  /** Drops the waiting edits and the failed save, such as after a reload from the host. */
  reset(): void;
};

/** The pause after the last edit before the save starts. */
export const AUTOSAVE_DELAY_MS = 400;

/**
 * One save at a time. A change during a save replaces the queued document, so only the newest
 * document saves next. A failed save keeps its document for Retry, unless a newer document waits.
 */
export const createDraftAutosave = ({
  save,
  onStatus,
  onInFlight,
}: {
  save: (document: WorkflowDocument) => Promise<void>;
  onStatus: (status: SaveStatus) => void;
  /** Tells when a host save starts and when the last running save ends. */
  onInFlight: (inFlight: boolean) => void;
}): DraftAutosave => {
  let status: SaveStatus["status"] = "saved";
  let running = false;
  let paused = false;
  let waiting: WorkflowDocument | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let queued: WorkflowDocument | null = null;
  let failed: WorkflowDocument | null = null;

  const report = (next: SaveStatus): void => {
    status = next.status;
    onStatus(next);
  };

  const clearTimer = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const run = (document: WorkflowDocument): void => {
    if (!running) onInFlight(true);
    running = true;
    failed = null;
    if (status !== "saving") report({ status: "saving" });
    save(document).then(
      () => next({ status: "saved" }),
      (cause: unknown) => {
        if (queued === null) failed = document;
        next({ status: "failed", message: errorMessage(cause) });
      },
    );
  };

  const next = (settled: SaveStatus): void => {
    const document = queued;
    queued = null;
    if (document && !paused) {
      run(document);
      return;
    }
    // A paused editor keeps the queued edit until it resumes.
    if (document) waiting = document;
    running = false;
    onInFlight(false);
    // A waiting edit keeps Saving until its own save ends.
    if (waiting === null) report(settled);
  };

  const flush = (): void => {
    clearTimer();
    if (paused) return;
    const document = waiting;
    waiting = null;
    if (!document) return;
    if (running) queued = document;
    else run(document);
  };

  return {
    push: (document) => {
      waiting = document;
      if (status !== "saving") report({ status: "saving" });
      clearTimer();
      if (!paused) timer = setTimeout(flush, AUTOSAVE_DELAY_MS);
    },
    flush,
    retry: () => {
      if (!running && !paused && failed) run(failed);
    },
    pause: () => {
      paused = true;
      clearTimer();
    },
    resume: () => {
      paused = false;
      if (waiting !== null) timer = setTimeout(flush, AUTOSAVE_DELAY_MS);
    },
    reset: () => {
      clearTimer();
      waiting = null;
      queued = null;
      failed = null;
      if (!running) report({ status: "saved" });
    },
  };
};
