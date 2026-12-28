import type { RuntimeKind } from "@openducktor/contracts";
import type { RepositorySectionId, SettingsSectionId } from "./settings-modal-constants";
import type { SettingsWorkspaceSelectionPolicy } from "./settings-workspace-selection";

export type SettingsDeepLink =
  | {
      kind: "repository-configuration" | "repository-actions" | "repository-git";
      workspaceId: string | null;
    }
  | {
      kind: "global";
      section: Exclude<SettingsSectionId, "repositories">;
    }
  | { kind: "runtime"; runtimeKind: RuntimeKind };

export type SettingsContentFocusRequest =
  | { kind: "repository-actions" }
  | { kind: "runtime-executable"; runtimeKind: RuntimeKind };

type GlobalSettingsDeepLinkResolution = {
  scope: "global";
  navigation: {
    section: Exclude<SettingsSectionId, "repositories">;
  };
  contentFocus?: SettingsContentFocusRequest;
};

type RepositorySettingsDeepLinkResolution = {
  scope: "repository";
  navigation: {
    section: "repositories";
    repositorySection: RepositorySectionId;
  };
  workspaceSelectionPolicy: SettingsWorkspaceSelectionPolicy;
  contentFocus?: SettingsContentFocusRequest;
};

export type SettingsDeepLinkResolution =
  | GlobalSettingsDeepLinkResolution
  | RepositorySettingsDeepLinkResolution;

const repositoryDestination = (
  workspaceId: string | null,
  repositorySection: RepositorySectionId,
): RepositorySettingsDeepLinkResolution => ({
  scope: "repository",
  navigation: { section: "repositories", repositorySection },
  workspaceSelectionPolicy: { kind: "required", workspaceId },
});

export const resolveSettingsDeepLink = (deepLink: SettingsDeepLink): SettingsDeepLinkResolution => {
  switch (deepLink.kind) {
    case "global":
      return {
        scope: "global",
        navigation: { section: deepLink.section },
      };
    case "runtime":
      return {
        scope: "global",
        navigation: { section: "runtimes" },
        contentFocus: { kind: "runtime-executable", runtimeKind: deepLink.runtimeKind },
      };
    case "repository-configuration":
      return repositoryDestination(deepLink.workspaceId, "configuration");
    case "repository-git":
      return repositoryDestination(deepLink.workspaceId, "git");
    case "repository-actions":
      return {
        ...repositoryDestination(deepLink.workspaceId, "scripts"),
        contentFocus: { kind: "repository-actions" },
      };
  }
};
