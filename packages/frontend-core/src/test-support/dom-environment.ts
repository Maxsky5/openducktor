// Import this module first in a test file that renders React. Package tests run without DOM globals.
import { afterEach } from "bun:test";
import { registerHtmlDocument } from "./html-document";
import { clearQueryTimers } from "./query-timers";
import { enableReactActEnvironment } from "./react-act-environment";

registerHtmlDocument();
enableReactActEnvironment();
const { cleanup } = await import("@testing-library/react");
afterEach(() => {
  cleanup();
  clearQueryTimers();
});
