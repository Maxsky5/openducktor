// Import this module first in a test file that renders React. Package tests run without DOM globals.
import { afterEach } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { enableReactActEnvironment } from "./react-act-environment";

if (globalThis.document === undefined) {
  GlobalRegistrator.register();
  // The apps open an HTML5 document. Happy DOM starts without a doctype or compatMode, so give its
  // document the same standards mode. In quirks mode, KaTeX warns when it loads.
  const document = globalThis.window.document;
  document.prepend(document.implementation.createDocumentType("html", "", ""));
  Object.defineProperty(document, "compatMode", {
    configurable: true,
    get: () => (document.doctype ? "CSS1Compat" : "BackCompat"),
  });
}
enableReactActEnvironment();
const { cleanup } = await import("@testing-library/react");
afterEach(() => {
  cleanup();
});
