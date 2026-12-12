import { describe, expect, mock, test } from "bun:test";
import type {
  AgentAssetDefinition,
  AgentAssetDeleteInput,
  RuntimeKind,
} from "@openducktor/contracts";
import {
  type AgentAssetRuntimeSnapshot,
  buildAgentAssetRows,
} from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { AgentAssetDeleteDialog } from "./agent-asset-delete-dialog";
import { AgentAssetScopeProvider } from "./agent-asset-scope";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { NO_NATIVE_FIELDS } from "@openducktor/frontend-core/test-support/agent-asset-fixtures";

const USER_SCOPE = { runnerId: TEST_RUNNER_ID, workspace: null };

const server = (runtimeKind: RuntimeKind, deletable = true): AgentAssetDefinition => ({
  id: `${runtimeKind}-docs`,
  kind: "mcp_server",
  name: "docs",
  description: null,
  level: "user",
  source: "user",
  sourceLabel: null,
  path: `/home/me/${runtimeKind}.json`,
  readers: [runtimeKind],
  gitTracked: false,
  active: true,
  enabled: true,
  stateReason: null,
  actions: { edit: true, delete: deletable, toggle: true, toggleReason: null },
  revision: "r1",
  content: null,
});

const copiesOf = (definitions: AgentAssetDefinition[]) => {
  const snapshots: AgentAssetRuntimeSnapshot[] = definitions.map((definition) => ({
    runtimeKind: definition.readers[0] ?? "claude",
    assets: {
      status: "loaded",
      definitions: [definition],
      nativeFields: NO_NATIVE_FIELDS,
      creatable: [],
    },
    connections: [],
    connectionsError: null,
  }));
  return buildAgentAssetRows(snapshots, "mcp_server")[0]?.copies ?? [];
};

describe("AgentAssetDeleteDialog", () => {
  test("deletes the other copies that the user checks, and keeps a read-only one", async () => {
    const agentAssetDelete = mock(async (_input: AgentAssetDeleteInput) => ({
      status: "deleted" as const,
    }));
    const [codex, claude, opencode] = copiesOf([
      server("codex"),
      server("claude"),
      server("opencode", false),
    ]);
    render(
      <QueryProvider connection={createTestClientConnection({ client: { agentAssetDelete } })}>
        <AgentAssetScopeProvider scope={USER_SCOPE} checkout={null}>
          <AgentAssetDeleteDialog
            open
            onOpenChange={() => {}}
            onCloseAutoFocus={() => {}}
            copy={codex!}
            otherCopies={[claude!, opencode!]}
          />
        </AgentAssetScopeProvider>
      </QueryProvider>,
    );

    expect(screen.getByText("Read-only here. Remove it from its source.")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /^Claude/ }));
    expect(screen.getByText(/of Claude and Codex\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete 2 copies" }));

    await waitFor(() => expect(agentAssetDelete).toHaveBeenCalledTimes(2));
    expect(agentAssetDelete.mock.calls.map(([input]) => input.definition.runtimeKind)).toEqual([
      "codex",
      "claude",
    ]);
  });

  test("a copy that fails to delete stays named in the dialog with its error", async () => {
    const agentAssetDelete = mock(async (input: AgentAssetDeleteInput) => {
      if (input.definition.runtimeKind === "claude") throw new Error("Locked.");
      return { status: "deleted" as const };
    });
    const [codex, claude] = copiesOf([server("codex"), server("claude")]);
    const onOpenChange = mock((_open: boolean) => {});
    render(
      <QueryProvider connection={createTestClientConnection({ client: { agentAssetDelete } })}>
        <AgentAssetScopeProvider scope={USER_SCOPE} checkout={null}>
          <AgentAssetDeleteDialog
            open
            onOpenChange={onOpenChange}
            onCloseAutoFocus={() => {}}
            copy={codex!}
            otherCopies={[claude!]}
          />
        </AgentAssetScopeProvider>
      </QueryProvider>,
    );

    fireEvent.click(screen.getByRole("checkbox", { name: /^Claude/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete 2 copies" }));

    expect(await screen.findByText("Claude: Locked.")).toBeTruthy();
    expect(agentAssetDelete).toHaveBeenCalledTimes(2);
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
