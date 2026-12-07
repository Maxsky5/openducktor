import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * Registers a happy-dom document when the test worker has none. The app pages are HTML5 documents,
 * but happy-dom starts without a doctype or compatMode. KaTeX reads that mode when it loads and
 * warns in quirks mode, so give the document the standards mode of the pages.
 */
export const registerHtmlDocument = (): void => {
  if (globalThis.document !== undefined) return;
  GlobalRegistrator.register();
  const document = globalThis.window.document;
  document.prepend(document.implementation.createDocumentType("html", "", ""));
  Object.defineProperty(document, "compatMode", {
    configurable: true,
    get: () => (document.doctype ? "CSS1Compat" : "BackCompat"),
  });
};
