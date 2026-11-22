import { describe, expect, mock, test } from "bun:test";
import type { AgentAssetDefinition } from "@openducktor/contracts";
import {
  type AgentAssetRuntimeSnapshot,
  buildAgentAssetRows,
} from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryProvider } from "@/test-utils/query-provider";
import { AgentAssetScopeProvider } from "./agent-asset-scope";
import { AgentAssetTable, type AgentAssetTableActions } from "./agent-asset-table";
import { NO_NATIVE_FIELDS } from "@openducktor/frontend-core/test-support/agent-asset-fixtures";

const skill = (actions: Partial<AgentAssetDefinition["actions"]>): AgentAssetDefinition => ({
  id: "review",
  kind: "skill",
  name: "review",
  description: "Reviews a diff.",
  level: "user",
  source: "user",
  sourceLabel: null,
  path: "/home/me/.claude/skills/review/SKILL.md",
  readers: ["claude"],
  gitTracked: false,
  active: true,
  enabled: true,
  stateReason: null,
  actions: { edit: true, delete: true, toggle: false, toggleReason: null, ...actions },
  revision: "r1",
  content: {
    kind: "skill",
    instructions: "Review it.",
    invocation: "agent_and_user",
    native: { format: "yaml", text: "", options: {} },
  },
});

const renderTable = (definition: AgentAssetDefinition, actions: AgentAssetTableActions) => {
  const snapshot: AgentAssetRuntimeSnapshot = {
    runtimeKind: "claude",
    assets: {
      status: "loaded",
      definitions: [definition],
      nativeFields: NO_NATIVE_FIELDS,
      creatable: [],
    },
    connections: [],
    connectionsError: null,
  };
  render(
    <QueryProvider connection={createTestClientConnection({ client: {} })}>
      <AgentAssetScopeProvider workspace={null}>
        <TooltipProvider>
          <AgentAssetTable
            rows={buildAgentAssetRows([snapshot], "skill")}
            runtimes={["claude"]}
            loadingRuntimes={[]}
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
  test("a copy edits in one click and deletes from its menu", async () => {
    const actions = tableActions();
    renderTable(skill({}), actions);

    fireEvent.click(screen.getByRole("button", { name: "Edit review in Claude" }));
    expect(actions.onEdit).toHaveBeenCalledTimes(1);

    const trigger = screen.getByRole("button", { name: "More actions for review in Claude" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Delete"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Delete" }));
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

  test("a read-only copy has no menu", () => {
    renderTable(skill({ edit: false, delete: false }), tableActions());

    expect(screen.queryByRole("button", { name: "Edit review in Claude" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions for review in Claude" })).toBeNull();
  });
});
