import { describe, expect, test } from "bun:test";
import { resolveSettingsDeepLink } from "./settings-deep-link";

describe("resolveSettingsDeepLink", () => {
  test("opens a global settings section directly", () => {
    expect(resolveSettingsDeepLink({ kind: "global", section: "notifications" })).toEqual({
      scope: "global",
      navigation: { section: "notifications" },
    });
  });

  test("resolves the repository actions intent as one complete settings destination", () => {
    const deepLink = {
      kind: "repository-actions" as const,
      workspaceId: "repo-two",
    };

    expect(resolveSettingsDeepLink(deepLink)).toEqual({
      scope: "repository",
      navigation: {
        section: "repositories",
        repositorySection: "scripts",
      },
      workspaceSelectionPolicy: {
        kind: "required",
        workspaceId: "repo-two",
      },
      contentFocus: {
        kind: "repository-actions",
      },
    });
  });

  test("opens the Git section of a repository", () => {
    expect(resolveSettingsDeepLink({ kind: "repository-git", workspaceId: "repo" })).toEqual({
      scope: "repository",
      navigation: { section: "repositories", repositorySection: "git" },
      workspaceSelectionPolicy: { kind: "required", workspaceId: "repo" },
    });
  });

  test("preserves an explicit missing repository without choosing a fallback", () => {
    expect(resolveSettingsDeepLink({ kind: "repository-actions", workspaceId: null })).toEqual({
      scope: "repository",
      navigation: {
        section: "repositories",
        repositorySection: "scripts",
      },
      workspaceSelectionPolicy: {
        kind: "required",
        workspaceId: null,
      },
      contentFocus: {
        kind: "repository-actions",
      },
    });
  });
});
