import { describe, expect, mock, test } from "bun:test";
import type { AgentAssetDefinition } from "@openducktor/contracts";
import { buildAgentAssetRows } from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryProvider } from "@/test-utils/query-provider";
import { AgentAssetScopeProvider } from "./agent-asset-scope";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { AgentAssetTable, type AgentAssetTableActions } from "./agent-asset-table";
import {
  createAgentAssetDefinitionFixture,
  createLoadedAssetSnapshotFixture,
} from "@openducktor/frontend-core/test-support/agent-asset-fixtures";

const USER_SCOPE = { runnerId: TEST_RUNNER_ID, workspace: null };

const skill = (actions: Partial<AgentAssetDefinition["actions"]>): AgentAssetDefinition =>
  createAgentAssetDefinitionFixture({
    description: "Reviews a diff.",
    path: "/home/me/.claude/skills/review/SKILL.md",
    actions: { edit: true, delete: true, toggle: false, toggleReason: null, ...actions },
    content: {
      kind: "skill",
      instructions: "Review it.",
      invocation: "agent_and_user",
      native: { format: "yaml", text: "", options: {} },
    },
  });

const renderTable = (definition: AgentAssetDefinition, actions: AgentAssetTableActions) => {
  render(
    <QueryProvider connection={createTestClientConnection({ client: {} })}>
      <AgentAssetScopeProvider scope={USER_SCOPE} checkout={null}>
        <TooltipProvider>
          <AgentAssetTable
            rows={buildAgentAssetRows(
              [createLoadedAssetSnapshotFixture("claude", [definition])],
              "skill",
            )}
            runtimes={["claude"]}
            empty={<p>Empty</p>}
            actions={actions}
          />
        </TooltipProvider>
      </AgentAssetScopeProvider>
    </QueryProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Show definitions of review" }));
};

const tableActions = (): AgentAssetTableActions => ({
  add: () => ({ reason: "No store." }),
  onEdit: mock(() => {}),
  onDelete: mock(() => {}),
});

describe("AgentAssetTable", () => {
  test("a copy edits and deletes in one click", () => {
    const actions = tableActions();
    renderTable(skill({}), actions);

    fireEvent.click(screen.getByRole("button", { name: "Edit review in Claude" }));
    expect(actions.onEdit).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Delete review in Claude" }));
    expect(actions.onDelete).toHaveBeenCalledTimes(1);
  });

  test("the description unfolds in its place when the row opens and closes", async () => {
    renderTable(skill({}), tableActions());
    const description = screen.getByText("Reviews a diff.");
    expect(description.className).not.toContain("truncate");

    fireEvent.click(screen.getByRole("button", { name: "Hide definitions of review" }));

    expect(screen.getByText("Reviews a diff.")).toBe(description);
    expect(description.className).toContain("truncate");
    // The definitions close with an exit animation and then leave the page.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Edit review in Claude" })).toBeNull(),
    );
  });

  test("a read-only copy has no edit or delete button", () => {
    renderTable(skill({ edit: false, delete: false }), tableActions());

    expect(screen.queryByRole("button", { name: "Edit review in Claude" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete review in Claude" })).toBeNull();
  });
});
