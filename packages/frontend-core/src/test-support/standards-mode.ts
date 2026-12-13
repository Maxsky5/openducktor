/**
 * The app pages are HTML5 documents, but happy-dom starts without a doctype or compatMode. KaTeX
 * reads that mode when it loads and warns in quirks mode, so give the document the standards mode
 * of the pages.
 */
export const setStandardsMode = (document: Document): void => {
  document.prepend(document.implementation.createDocumentType("html", "", ""));
  Object.defineProperty(document, "compatMode", {
    configurable: true,
    get: () => (document.doctype ? "CSS1Compat" : "BackCompat"),
  });
};
