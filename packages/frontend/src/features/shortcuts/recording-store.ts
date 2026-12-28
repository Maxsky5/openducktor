import { createStore } from "zustand/vanilla";

type Preparer = (recording: boolean) => Promise<void>;

const recording = createStore<boolean>(() => false);
let preparer: Preparer | null = null;

const publish = (next: boolean) => {
  if (recording.getState() === next) return;
  if (next) document.documentElement.setAttribute("data-shortcut-recording", "true");
  else document.documentElement.removeAttribute("data-shortcut-recording");
  recording.setState(next, true);
};

/**
 * The one owner of shortcut recording. While active, no app shortcut runs, position hints hide,
 * and Electron main leaves every key to the recorder.
 */
export const shortcutRecording = {
  isActive: recording.getState,
  subscribe: recording.subscribe,
  /** The input owner installs the recording mode of its shell, such as Electron menu rules. */
  setPreparer(next: Preparer): () => void {
    preparer = next;
    return () => {
      if (preparer === next) preparer = null;
    };
  },
  async begin(): Promise<void> {
    if (!preparer)
      throw new Error("Shortcut recording is unavailable. Reload the app and try again.");
    publish(true);
    await preparer(true);
  },
  async end(): Promise<void> {
    if (!recording.getState()) return;
    publish(false);
    await preparer?.(false);
  },
  /** The shell already left recording mode, such as Electron main on window blur. */
  ended(): void {
    publish(false);
  },
};
