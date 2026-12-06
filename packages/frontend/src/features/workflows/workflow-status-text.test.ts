import { describe, expect, test } from "bun:test";
import { workflowListStatus, workflowStatus } from "./workflow-status-text";

const status = (hasDraft: boolean, latestVersion: number | null) =>
  workflowStatus({ builtin: false, routeVersion: null, hasDraft, latestVersion });

describe("workflow status", () => {
  test("a draft before the first publication reads Draft", () => {
    expect(status(true, null)).toEqual({ label: "Draft", short: "Draft", tone: "draft" });
  });

  test("a draft after a publication names the version and the unpublished changes", () => {
    expect(status(true, 2)).toEqual({
      label: "Version 2 · Unpublished changes",
      short: "Draft",
      tone: "draft",
    });
  });

  test("a published workflow without a draft names its version", () => {
    expect(status(false, 2)).toEqual({
      label: "Version 2 · Published",
      short: "v2",
      tone: "published",
    });
  });

  test("the built-in workflow and a version route are locked", () => {
    expect(
      workflowStatus({ builtin: true, routeVersion: null, hasDraft: false, latestVersion: 1 }),
    ).toEqual({ label: "Built-in", short: "Built-in", tone: "locked" });
    expect(
      workflowStatus({ builtin: false, routeVersion: 1, hasDraft: true, latestVersion: 2 }),
    ).toEqual({ label: "Version 1 · Read-only", short: "v1", tone: "locked" });
  });

  test("the list names the state in the pill and the version under it", () => {
    const list = (hasDraft: boolean, latestVersion: number | null, builtin = false) =>
      workflowListStatus({ builtin, hasDraft, latestVersion });
    expect(list(true, null)).toEqual({
      pill: { label: "Draft", short: "Draft", tone: "draft" },
      version: null,
    });
    expect(list(true, 2)).toEqual({
      pill: { label: "Unpublished changes", short: "Unpublished changes", tone: "draft" },
      version: "Version 2",
    });
    expect(list(false, 2)).toEqual({
      pill: { label: "Published", short: "Published", tone: "published" },
      version: "Version 2",
    });
    expect(list(false, 1, true)).toEqual({
      pill: { label: "Read-only", short: "Read-only", tone: "locked" },
      version: null,
    });
  });
});
