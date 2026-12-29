import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { afterEach, describe, expect, test } from "bun:test";
import type { EffectiveRepoConfig, RepoAction } from "@openducktor/contracts";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { repoConfigFixture } from "@openducktor/frontend-core/test-support/repo-config-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SettingsModalContext } from "@/components/features/settings/settings-modal-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SessionRepoActions } from "./session-repo-actions";

const testAction: RepoAction = {
  id: "test",
  icon: "test",
  name: "Test",
  command: "bun test",
  runOnWorktreeCreate: false,
  waitBeforeAgentStart: false,
};

const renderActions = (config: EffectiveRepoConfig) => {
  const connection = createTestClientConnection();
  connection.queryClient.setQueryData(
    repoConfigQueryOptions("repo", TEST_RUNNER_ID).queryKey,
    config,
  );
  return render(
    <ClientConnectionProvider connection={connection}>
      <SettingsModalContext.Provider value={{ openSettings: () => {} }}>
        <TooltipProvider>
          <SessionRepoActions
            runnerId={TEST_RUNNER_ID}
            workspace={{ workspaceId: "repo" }}
            terminal={{ startBlockedReason: null, onRunAction: () => {} }}
          />
        </TooltipProvider>
      </SettingsModalContext.Provider>
    </ClientConnectionProvider>,
  );
};

const actions = { items: [testAction], defaultActionId: "test" };

afterEach(cleanup);

describe("SessionRepoActions", () => {
  test("shows the file problem instead of the actions when the file blocks them", async () => {
    renderActions({
      ...repoConfigFixture({ actions }),
      blockedSharedSettings: {
        names: ["actions"],
        problem: {
          path: ".openducktor.json",
          message: ".openducktor.json is not valid JSON.",
          nextAction: "Fix the JSON syntax, then save the file.",
        },
      },
    });

    expect(screen.queryByRole("button", { name: "Run Test" })).toBeNull();
    const unavailable = screen.getByRole("button", { name: "Repository actions unavailable" });
    expect(unavailable.hasAttribute("disabled")).toBe(true);
    const trigger = unavailable.parentElement;
    if (!trigger) throw new Error("Expected the tooltip trigger around the button");
    fireEvent.focus(trigger);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Repository actions are blocked. .openducktor.json is not valid JSON. Fix the JSON syntax, then save the file.",
    );
  });
});
