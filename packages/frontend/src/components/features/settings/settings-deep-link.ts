import type { RuntimeKind } from "@openducktor/contracts";
import type { RepositorySectionId, SettingsSectionId } from "./settings-modal-constants";
import type { SettingsWorkspaceSelectionPolicy } from "./settings-workspace-selection";

export type SettingsDeepLink =
  | { kind: "custom-agent-roles" }
  | {
      kind: "repository-configuration" | "repository-actions" | "repository-git";
      repositoryPath: string | null;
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

export const resolveSettingsDeepLink = (deepLink: SettingsDeepLink): SettingsDeepLinkResolution => {
  switch (deepLink.kind) {
    case "global":
      return {
        scope: "global",
        navigation: { section: deepLink.section },
      };
    case "custom-agent-roles":
      return { scope: "global", navigation: { section: "custom-agent-roles" } };
    case "runtime":
      return {
        scope: "global",
        navigation: { section: "runtimes" },
        contentFocus: { kind: "runtime-executable", runtimeKind: deepLink.runtimeKind },
      };
    case "repository-configuration":
      return {
        scope: "repository",
        navigation: {
          section: "repositories",
          repositorySection: "configuration",
        },
        workspaceSelectionPolicy: {
          kind: "required",
          repoPath: deepLink.repositoryPath,
        },
      };
    case "repository-git":
      return {
        scope: "repository",
        navigation: {
          section: "repositories",
          repositorySection: "git",
        },
        workspaceSelectionPolicy: {
          kind: "required",
          repoPath: deepLink.repositoryPath,
        },
      };
    case "repository-actions":
      return {
        scope: "repository",
        navigation: {
          section: "repositories",
          repositorySection: "scripts",
        },
        workspaceSelectionPolicy: {
          kind: "required",
          repoPath: deepLink.repositoryPath,
        },
        contentFocus: {
          kind: "repository-actions",
        },
      };
  }
};
