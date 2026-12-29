import { mock } from "bun:test";
import { act } from "react";
import { flush } from "./workspace-hook-test-fixtures";

const dispatchEventListener = (
  listener: EventListenerOrEventListenerObject,
  event: Event,
): void => {
  if ("handleEvent" in listener) {
    listener.handleEvent(event);
    return;
  }
  listener(event);
};

export const createBrowserListenerHarness = () => {
  let focusHandler: EventListenerOrEventListenerObject | null = null;
  const originalWindowAddEventListener = window.addEventListener.bind(window);
  const originalWindowRemoveEventListener = window.removeEventListener.bind(window);
  const originalDocumentAddEventListener = document.addEventListener.bind(document);
  const originalDocumentRemoveEventListener = document.removeEventListener.bind(document);

  const addWindowEventListener = mock(
    (event: string, handler: EventListenerOrEventListenerObject) => {
      if (event === "focus") {
        focusHandler = handler;
      }
    },
  );
  const removeWindowEventListener = mock((_event: string) => {});
  const addDocumentEventListener = mock(
    (_event: string, _handler: EventListenerOrEventListenerObject) => {},
  );
  const removeDocumentEventListener = mock((_event: string) => {});

  window.addEventListener = addWindowEventListener;
  window.removeEventListener = removeWindowEventListener;
  document.addEventListener = addDocumentEventListener;
  document.removeEventListener = removeDocumentEventListener;

  const restoreBrowserGlobals = () => {
    window.addEventListener = originalWindowAddEventListener;
    window.removeEventListener = originalWindowRemoveEventListener;
    document.addEventListener = originalDocumentAddEventListener;
    document.removeEventListener = originalDocumentRemoveEventListener;
  };

  return {
    addWindowEventListener,
    removeWindowEventListener,
    addDocumentEventListener,
    removeDocumentEventListener,
    triggerFocus: async () => {
      const handler = focusHandler;
      if (!handler) {
        throw new Error("Expected focus handler to be registered");
      }

      await act(async () => {
        dispatchEventListener(handler, new Event("focus"));
      });
      await flush();
    },
    restoreBrowserGlobals,
  };
};
