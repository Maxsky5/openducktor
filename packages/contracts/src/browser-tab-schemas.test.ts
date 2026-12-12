import { describe, expect, test } from "bun:test";
import { browserTabSummarySchema } from "./browser-tab-schemas";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

/** A summary as an older host sends it: without `viewport`. */
const olderHostSummary = {
  runnerId: RUNNER_ID,
  tabId: "10000000-0000-4000-8000-000000000001",
  revision: 1,
  owner: { kind: "task", workspaceId: "repo", taskId: "task-1" },
  createdBy: "user",
  shared: false,
  openerTabId: null,
  surface: "panel",
  page: "host",
  started: true,
  live: true,
  url: "http://localhost:3000/",
  title: null,
  favicon: null,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: null,
  prompts: [],
  downloads: [],
  agentActive: false,
};

describe("browserTabSummarySchema", () => {
  test("reads a summary without a viewport, from an older host, as a page that fits its area", () => {
    expect(browserTabSummarySchema.parse(olderHostSummary).viewport).toBeNull();
  });
});
