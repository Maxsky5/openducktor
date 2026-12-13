import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { setStandardsMode } from "./standards-mode";

/** Registers a happy-dom document in standards mode when the test worker has none. */
export const registerHtmlDocument = (): void => {
  if (globalThis.document !== undefined) return;
  GlobalRegistrator.register();
  setStandardsMode(globalThis.window.document);
};
