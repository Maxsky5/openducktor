import { describe, expect, test } from "bun:test";
import {
  INITIAL_NAVIGATION,
  getOpenState,
  selectRepositorySection,
  selectSection,
} from "./settings-modal-open-state";
import type { PromptView } from "./settings-prompt-owners";

describe("getOpenState", () => {
  test("opens notifications", () => {
    expect(
      getOpenState({ kind: "global", section: "notifications" }, INITIAL_NAVIGATION).navigation
        .section,
    ).toBe("notifications");
  });

  test("opens scripts for the requested repository", () => {
    expect(
      getOpenState(
        {
          kind: "repository-actions",
          repositoryPath: "/repo-two",
        },
        INITIAL_NAVIGATION,
      ),
    ).toEqual({
      workspaceSelectionPolicy: {
        kind: "required",
        repoPath: "/repo-two",
      },
      navigation: {
        ...INITIAL_NAVIGATION,
        section: "repositories",
        repositorySection: "scripts",
      },
      focusRequest: {
        kind: "repository-actions",
      },
    });
  });

  test("opens the tab of the requested runtime", () => {
    expect(getOpenState({ kind: "runtime", runtimeKind: "claude" }, INITIAL_NAVIGATION)).toEqual({
      workspaceSelectionPolicy: undefined,
      navigation: { ...INITIAL_NAVIGATION, section: "runtimes" },
      focusRequest: { kind: "runtime-executable", runtimeKind: "claude" },
    });
  });

  test("opens at the initial section", () => {
    expect(getOpenState(undefined, INITIAL_NAVIGATION)).toEqual({
      navigation: INITIAL_NAVIGATION,
      workspaceSelectionPolicy: undefined,
      focusRequest: null,
    });
  });
});

describe("section picks", () => {
  const workflowView: PromptView = { screen: "workflow", workflowId: "flow" };

  test("goes back to the list of System prompts when the user picks it again", () => {
    const open = {
      ...INITIAL_NAVIGATION,
      section: "prompts" as const,
      globalPromptView: workflowView,
    };
    expect(selectSection(open, "prompts").globalPromptView).toEqual(
      INITIAL_NAVIGATION.globalPromptView,
    );
    expect(selectSection({ ...open, section: "general" }, "prompts")).toEqual(open);
  });

  test("goes back to the list of Repository prompts when the user picks it again", () => {
    const open = {
      ...INITIAL_NAVIGATION,
      repositorySection: "prompts" as const,
      repoPromptView: workflowView,
    };
    expect(selectRepositorySection(open, "prompts").repoPromptView).toEqual(
      INITIAL_NAVIGATION.repoPromptView,
    );
    expect(selectRepositorySection({ ...open, repositorySection: "git" }, "prompts")).toEqual(open);
  });
});
