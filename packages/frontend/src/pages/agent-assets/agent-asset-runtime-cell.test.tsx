import { describe, expect, mock, test } from "bun:test";
import type { AgentAssetDefinition } from "@openducktor/contracts";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryProvider } from "@/test-utils/query-provider";
import { type AgentAssetAddAction, AgentAssetRuntimeCell } from "./agent-asset-runtime-cell";
import { AgentAssetScopeProvider } from "./agent-asset-scope";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const USER_SCOPE = { runnerId: TEST_RUNNER_ID, workspace: null };

type Client = NonNullable<Parameters<typeof createTestClientConnection>[0]>["client"];

const server: AgentAssetDefinition = {
  id: "docs",
  kind: "mcp_server",
  name: "docs",
  description: null,
  level: "user",
  source: "user",
  sourceLabel: null,
  path: null,
  readers: ["codex"],
  gitTracked: false,
  active: true,
  enabled: true,
  stateReason: null,
  actions: { edit: true, delete: true, toggle: true, toggleReason: null },
  revision: "r1",
  content: null,
};

const renderCell = (
  cell: Parameters<typeof AgentAssetRuntimeCell>[0]["cell"],
  add: AgentAssetAddAction = { run: mock(() => {}) },
  client: Client = {},
) =>
  render(
    <QueryProvider connection={createTestClientConnection({ client })}>
      <AgentAssetScopeProvider scope={USER_SCOPE} checkout={null}>
        <TooltipProvider>
          <AgentAssetRuntimeCell runtimeKind="codex" name="docs" cell={cell} add={add} />
        </TooltipProvider>
      </AgentAssetScopeProvider>
    </QueryProvider>,
  );

describe("AgentAssetRuntimeCell", () => {
  test("an unavailable runtime says only that, because the status banner has the reason", () => {
    renderCell({ state: "not_available" });

    expect(screen.getByText("Not available")).toBeTruthy();
  });

  test("an enabled definition turns off with its switch", async () => {
    const agentAssetSetEnabled = mock(async () => ({ ok: true as const }));
    renderCell(
      {
        state: "enabled",
        definition: server,
        connection: null,
      },
      undefined,
      { agentAssetSetEnabled },
    );

    fireEvent.click(screen.getByRole("switch", { name: "Disable docs in Codex" }));
    await screen.findByRole("switch", { name: "Disable docs in Codex" });
    expect(agentAssetSetEnabled).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspace: null,
      definition: { runtimeKind: "codex", id: "docs" },
      enabled: false,
    });
  });

  test("a server that needs sign-in offers the runtime sign-in and shows its failure", async () => {
    const agentAssetMcpSignIn = mock(async () => {
      throw new Error("The runtime refused the sign-in.");
    });
    renderCell(
      {
        state: "enabled",
        definition: server,
        connection: {
          status: "known",
          connection: {
            name: "docs",
            state: "needs_sign_in",
            error: null,
            signIn: { via: "runtime" },
          },
        },
      },
      undefined,
      { agentAssetMcpSignIn },
    );

    fireEvent.click(screen.getByRole("button", { name: "Sign in to docs with Codex" }));
    expect(await screen.findByText("The runtime refused the sign-in.")).toBeTruthy();
    expect(agentAssetMcpSignIn).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspace: null,
      runtimeKind: "codex",
      serverName: "docs",
    });
  });

  test("a runtime without a sign-in call shows its CLI instructions", () => {
    renderCell({
      state: "enabled",
      definition: server,
      connection: {
        status: "known",
        connection: {
          name: "docs",
          state: "needs_sign_in",
          error: null,
          signIn: { via: "cli", instructions: "Run claude mcp login docs." },
        },
      },
    });

    expect(
      screen.getByRole("button", { name: "Needs sign-in. Run claude mcp login docs." }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Sign in/ })).toBeNull();
  });

  test("an enabled MCP server shows Checking while its connection loads", () => {
    renderCell(
      {
        state: "enabled",
        definition: server,
        connection: { status: "checking" },
      },
      undefined,
    );

    expect(screen.getByText("Checking")).toBeTruthy();
  });

  test("a server that the runtime has not started yet says when it starts", () => {
    renderCell({
      state: "enabled",
      definition: server,
      connection: {
        status: "known",
        connection: { name: "docs", state: "not_started", error: null, signIn: null },
      },
    });

    expect(
      screen.getByRole("button", {
        name: "Not started. The runtime starts this server when an agent session uses it.",
      }),
    ).toBeTruthy();
  });

  test("a missing definition offers Add to this runtime", () => {
    const run = mock(() => {});
    renderCell({ state: "not_present" }, { run });

    fireEvent.click(screen.getByRole("button", { name: "Add docs to Codex" }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("a missing definition that cannot be added says why", () => {
    renderCell(
      { state: "not_present" },
      { reason: "Antigravity has no repository-level MCP servers." },
    );

    expect(screen.getByText("Antigravity has no repository-level MCP servers.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add docs to Codex" })).toBeNull();
  });

  test("an unused definition shows its reason and offers no Add", () => {
    renderCell({ state: "unused", reason: "OpenCode uses a primary agent." });

    expect(
      screen.getByRole("button", { name: "Not in use. OpenCode uses a primary agent." }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add docs to Codex" })).toBeNull();
  });
});
