/** The Cite page. Run `bun run build:page` in apps/mobile to build its HTML file. */
import { defineIsolatedPage } from "./page-asset";

export const CITE_PAGE = defineIsolatedPage(
  "cite-text",
  require("../../../assets/pages/cite-text.html"),
);
