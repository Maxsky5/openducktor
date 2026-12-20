import type {
  ClientFeedback,
  ClientFeedbackKind,
  ClientFeedbackOptions,
} from "@openducktor/frontend-core/platform/client-feedback";
import { createStore } from "zustand/vanilla";

export type FeedbackMessage = {
  id: string;
  kind: ClientFeedbackKind;
  message: string;
  description: string | null;
  /** Milliseconds, or `null` to keep the message until a dismissal. */
  duration: number | null;
  action?: ClientFeedbackOptions["action"];
};

export type FeedbackState = {
  messages: FeedbackMessage[];
  /** The messages whose full text the reader opened. An open toast stays until a dismissal. */
  expanded: readonly string[];
  /**
   * The open windows above the root view that can show the toasts, oldest first. On Android, a
   * React Native `Modal` is its own window and covers the root view.
   */
  windows: string[];
  /** The open menus. A menu sits near its anchor, often under the toasts, so toasts wait for it. */
  menus: number;
  /** Layout shared by the two in-app feedback stacks. These values stay in memory. */
  toastStackHeight: number;
  startupVisible: boolean;
  startupCovers: number;
  nativeModalCount: number;
};

/** Whether an open menu hides the toasts. */
export const toastsCoveredBy = (state: FeedbackState): boolean => state.menus > 0;

export const startupCoveredBy = (state: FeedbackState): boolean =>
  toastsCoveredBy(state) || state.startupCovers > 0;

/** The window that shows the toasts: the newest open window, or `null` for the root view. */
export const toastWindowOf = (state: FeedbackState): string | null => state.windows.at(-1) ?? null;

const DEFAULT_DURATION_MS = 4_000;
const ERROR_DURATION_MS = 7_000;
const MAX_VISIBLE = 3;

/**
 * Short in-app feedback for the results of the user's own actions. Host notification events never
 * reach it, because the app creates no notification runtime.
 */
export const createFeedbackStore = () => {
  const store = createStore<FeedbackState>(() => ({
    messages: [],
    expanded: [],
    windows: [],
    menus: 0,
    toastStackHeight: 0,
    startupVisible: false,
    startupCovers: 0,
    nativeModalCount: 0,
  }));
  let nextId = 1;
  // The messages that a window showed. A toast that moves to another window, as when a sheet
  // closes, then shows there at once and does not enter a second time.
  const presented = new Set<string>();
  const keepPresented = (messages: readonly FeedbackMessage[]) => {
    for (const id of presented) {
      if (!messages.some((entry) => entry.id === id)) presented.delete(id);
    }
  };
  const setMessages = (messages: FeedbackMessage[], folded?: string) => {
    keepPresented(messages);
    store.setState(({ expanded }) => ({
      messages,
      expanded: expanded.filter((id) => id !== folded && messages.some((entry) => entry.id === id)),
    }));
  };
  /** Opens or folds the full text of message `id`. */
  const toggleExpanded = (id: string) =>
    store.setState(({ expanded }) => ({
      expanded: expanded.includes(id)
        ? expanded.filter((entry) => entry !== id)
        : [...expanded, id],
    }));
  const dismiss = (id: string) =>
    setMessages(store.getState().messages.filter((entry) => entry.id !== id));
  const feedback: ClientFeedback = {
    show(kind, message, options) {
      const id = options?.id ?? `feedback-${nextId++}`;
      const duration =
        options?.duration === Infinity
          ? null
          : (options?.duration ?? (kind === "error" ? ERROR_DURATION_MS : DEFAULT_DURATION_MS));
      const entry: FeedbackMessage = {
        id,
        kind,
        message,
        description: options?.description ?? null,
        duration,
        ...(options?.action !== undefined && { action: options.action }),
      };
      const { messages } = store.getState();
      // A new message with the same ID shows folded.
      setMessages(
        [...messages.filter((existing) => existing.id !== id), entry].slice(-MAX_VISIBLE),
        id,
      );
    },
    dismiss,
  };
  /** Shows the toasts in the window `id` until the returned function runs. */
  const openWindow = (id: string): (() => void) => {
    store.setState(({ windows }) => ({ windows: [...windows, id] }));
    return () =>
      store.setState(({ windows }) => ({ windows: windows.filter((entry) => entry !== id) }));
  };
  /** Hides the toasts while a menu is open, until the returned function runs. */
  const openMenu = (): (() => void) => {
    store.setState(({ menus }) => ({ menus: menus + 1 }));
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      store.setState(({ menus }) => ({ menus: menus - 1 }));
    };
  };
  /** Startup cards can fill a sheet, so sheets hide them while short feedback stays visible. */
  const coverStartup = (): (() => void) => {
    store.setState(({ startupCovers }) => ({ startupCovers: startupCovers + 1 }));
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      store.setState(({ startupCovers }) => ({ startupCovers: startupCovers - 1 }));
    };
  };
  const openNativeModal = () => {
    store.setState(({ nativeModalCount }) => ({ nativeModalCount: nativeModalCount + 1 }));
    return () =>
      store.setState(({ nativeModalCount }) => ({ nativeModalCount: nativeModalCount - 1 }));
  };
  /** A window showed the toast of message `id`. */
  const markPresented = (id: string) => {
    if (store.getState().messages.some((entry) => entry.id === id)) presented.add(id);
  };
  /** Whether a window showed the toast of message `id` already. */
  const wasPresented = (id: string): boolean => presented.has(id);
  const setToastStackHeight = (toastStackHeight: number): void => {
    if (store.getState().toastStackHeight !== toastStackHeight)
      store.setState({ toastStackHeight });
  };
  const setStartupVisible = (startupVisible: boolean): void => {
    if (store.getState().startupVisible !== startupVisible) store.setState({ startupVisible });
  };
  return {
    store,
    feedback,
    dismiss,
    toggleExpanded,
    openWindow,
    openMenu,
    coverStartup,
    openNativeModal,
    markPresented,
    wasPresented,
    setToastStackHeight,
    setStartupVisible,
  };
};

export type FeedbackStore = ReturnType<typeof createFeedbackStore>;
