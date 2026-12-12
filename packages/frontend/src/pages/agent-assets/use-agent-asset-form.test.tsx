import { describe, expect, mock, test } from "bun:test";
import type { AgentAssetSaveResult } from "@openducktor/contracts";
import { agentAssetTargets } from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren, ReactElement } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { type AgentAssetFormState, createFormState } from "./agent-asset-form-model";
import { AgentAssetScopeProvider } from "./agent-asset-scope";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { useAgentAssetForm } from "./use-agent-asset-form";

const USER_SCOPE = { runnerId: TEST_RUNNER_ID, workspace: null };

type Client = NonNullable<Parameters<typeof createTestClientConnection>[0]>["client"];

const mcpState = (): AgentAssetFormState => ({
  ...createFormState({ kind: "mcp_server", level: "user", runtimes: ["claude", "codex"] }),
  name: "docs",
});

const renderForm = (result: AgentAssetSaveResult) => {
  const onClose = mock(() => {});
  const client: Client = { agentAssetSave: mock(async () => result) };
  const connection = createTestClientConnection({ client });
  const wrapper = ({ children }: PropsWithChildren): ReactElement => (
    <QueryProvider connection={connection}>
      <AgentAssetScopeProvider scope={USER_SCOPE} checkout={null}>
        {children}
      </AgentAssetScopeProvider>
    </QueryProvider>
  );
  const view = renderHook(
    () =>
      useAgentAssetForm({
        initialState: mcpState(),
        targets: agentAssetTargets([]),
        workspaceName: null,
        onClose,
      }),
    { wrapper },
  );
  return { ...view, onClose };
};

describe("useAgentAssetForm", () => {
  test("a rejected save keeps the form open and shows the host issues at their fields", async () => {
    const { result, onClose } = renderForm({
      status: "rejected",
      issues: [{ runtimeKind: null, field: "command", message: "Enter a command." }],
    });

    await act(() => result.current.actions.save());
    // The mutation tells the form that it settled after the save returns.
    await waitFor(() => expect(result.current.meta.isSaving).toBe(false));

    expect(onClose).not.toHaveBeenCalled();
    expect(result.current.meta.issuesFor("command")).toEqual([
      { runtimeKind: null, field: "command", message: "Enter a command." },
    ]);
    expect(result.current.meta.issuesFor("name")).toEqual([]);
  });

  test("a save that wrote files closes the form, also when one write failed", async () => {
    const { result, onClose } = renderForm({
      status: "applied",
      results: [
        { outcome: "saved", runtimeKinds: ["claude"], path: "claude.json" },
        { outcome: "failed", runtimeKinds: ["codex"], path: "config.toml", message: "Locked." },
      ],
    });

    await act(() => result.current.actions.save());
    // The mutation tells the form that it settled after the save returns.
    await waitFor(() => expect(result.current.meta.isSaving).toBe(false));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
