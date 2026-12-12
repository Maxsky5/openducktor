import { describe, expect, mock, test } from "bun:test";
import { GITHUB_PROVIDER_DESCRIPTOR, GITLAB_PROVIDER_DESCRIPTOR } from "@openducktor/contracts";
import { createGitProviderContextFixture } from "../../test-support/shared-test-fixtures";
import {
  issueImportActionLabel,
  issueImportBlockedReason,
  runIssueImport,
  toIssueImportState,
} from "./issue-import-provider";

const readyProvider = () => ({
  ...createGitProviderContextFixture(),
  descriptor: GITHUB_PROVIDER_DESCRIPTOR,
});

describe("issue import state", () => {
  test("keeps a failed provider read apart from missing setup", () => {
    const failed = toIssueImportState(undefined, new Error("provider context unavailable"));
    const missing = toIssueImportState(createGitProviderContextFixture({ enabled: false }), null);

    expect(failed).toEqual({
      kind: "read_failed",
      reason: "Could not read the Git provider. provider context unavailable",
    });
    expect(missing.kind).toBe("setup_missing");
    expect(toIssueImportState(undefined, null)).toEqual({ kind: "loading" });
    expect(toIssueImportState(readyProvider(), null).kind).toBe("ready");
  });

  test("blocks import while the provider loads or after a failed read", () => {
    expect(issueImportBlockedReason({ kind: "loading" })).toBe("Loading the Git provider…");
    expect(issueImportBlockedReason({ kind: "read_failed", reason: "Read failed." })).toBe(
      "Read failed.",
    );
    expect(issueImportBlockedReason({ kind: "setup_missing", reason: "Set up." })).toBeNull();
  });

  test("opens the Git settings only for missing setup", () => {
    const openImport = mock(() => {});
    const openGitSettings = mock(() => {});

    runIssueImport(
      { kind: "read_failed", reason: "Read failed." },
      { openImport, openGitSettings },
    );
    runIssueImport({ kind: "loading" }, { openImport, openGitSettings });
    expect(openGitSettings).not.toHaveBeenCalled();
    expect(openImport).not.toHaveBeenCalled();

    runIssueImport({ kind: "setup_missing", reason: "Set up." }, { openImport, openGitSettings });
    expect(openGitSettings).toHaveBeenCalledTimes(1);

    const ready = toIssueImportState(readyProvider(), null);
    runIssueImport(ready, { openImport, openGitSettings });
    expect(openImport).toHaveBeenCalledTimes(1);
  });

  test("names the issues of each provider in the import action", () => {
    const github = readyProvider();
    const gitlab = {
      ...readyProvider(),
      descriptor: GITLAB_PROVIDER_DESCRIPTOR,
      config: { ...github.config, id: "gitlab" },
    };
    const azure = { ...readyProvider(), config: { ...github.config, id: "azure_devops" } };

    expect(issueImportActionLabel({ kind: "ready", provider: github })).toBe(
      "Import tasks from GitHub Issues",
    );
    expect(issueImportActionLabel({ kind: "ready", provider: gitlab })).toBe(
      "Import tasks from GitLab issues",
    );
    expect(issueImportActionLabel({ kind: "ready", provider: azure })).toBe(
      "Import tasks from Azure DevOps work items",
    );
  });
});
