/**
 * Electron and the web app open an HTML5 document. Happy DOM starts without a doctype or
 * compatMode, so this gives its document the same standards mode as those entry pages.
 */
export const setStandardsMode = (document: Document): void => {
  document.prepend(document.implementation.createDocumentType("html", "", ""));
  Object.defineProperty(document, "compatMode", {
    configurable: true,
    get: () => (document.doctype ? "CSS1Compat" : "BackCompat"),
  });
};
