import { UNUSED_NO_PROJECT_WORKSPACE } from "@openducktor/frontend-core/workspaces/workspace-functions";
import {
  type WorkspaceAccessRef,
  workspaceAccessRef,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import { expect, test } from "bun:test";
import type { AgentAssetNativeField, RuntimeKind } from "@openducktor/contracts";
import type { AgentRuntimeCatalog } from "@openducktor/core";
import { agentAssetTargets } from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import {
  TEST_RUNNER_ID,
  testWorkspaceCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createRuntimeDefinitionsContextValue } from "@openducktor/frontend-core/test-support/runtime-hook-harness";
import { createHostRuntimeStatusContextValue } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { AgentAssetFormDialog } from "./agent-asset-form-dialog";
import { type AgentAssetFormState, createFormState } from "./agent-asset-form-model";
import { AgentAssetScopeProvider } from "./agent-asset-scope";

const FAILURE = "The runtime could not load model catalog. Request timed out. Retry this surface.";
const FAILED: AgentRuntimeCatalog = { models: { status: "failed", message: FAILURE } };
const LOADED: AgentRuntimeCatalog = {
  models: {
    status: "available",
    catalog: {
      models: [
        {
          id: "openai/gpt-x",
          providerId: "openai",
          providerName: "OpenAI",
          modelId: "gpt-x",
          modelName: "GPT X",
          variants: ["low", "high"],
        },
      ],
      defaultModelsByProvider: {},
    },
  },
};

const MODEL_FIELD: AgentAssetNativeField = {
  key: "model",
  type: "string",
  values: ["sonnet"],
  models: true,
  description: "Sets the model of the turn.",
  example: "model: sonnet",
  deprecated: false,
};

const file = (kind: "skill" | "subagent", runtimeKind: RuntimeKind) => ({
  kind,
  level: "user" as const,
  location: `~/.${runtimeKind}`,
  readers: [runtimeKind],
  nativeFormat: "yaml" as const,
  pathTemplate: `/${runtimeKind}/{name}.md`,
});

const targets = agentAssetTargets([
  {
    runtimeKind: "codex",
    creatable: [file("subagent", "codex")],
    nativeFields: { skill: [], subagent: [], mcp_server: [] },
  },
  {
    runtimeKind: "claude",
    creatable: [file("skill", "claude")],
    nativeFields: { skill: [MODEL_FIELD], subagent: [], mcp_server: [] },
  },
]);

const checkout = testWorkspaceCheckout("/repo", "workspace-1");
const scope = { runnerId: TEST_RUNNER_ID, workspace: { workspaceId: "workspace-1" } };

/** Opens the form on the page of a runtime whose model reads give `catalogs` in order. */
const openRuntimePage = (
  initialState: AgentAssetFormState,
  page: string,
  catalogs: AgentRuntimeCatalog[],
  workspace: WorkspaceAccessRef = checkout,
) => {
  const loadRepoRuntimeCatalog = async () => catalogs.shift() ?? FAILED;
  render(
    <QueryProvider>
      <RuntimeDefinitionsContext
        value={createRuntimeDefinitionsContextValue({ loadRepoRuntimeCatalog })}
      >
        <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
          <AgentAssetScopeProvider scope={scope} checkout={workspace}>
            <AgentAssetFormDialog
              open
              onOpenChange={() => {}}
              onCloseAutoFocus={() => {}}
              initialState={initialState}
              workspaceName="repo"
              targets={targets}
            />
          </AgentAssetScopeProvider>
        </HostRuntimeStatusContext>
      </RuntimeDefinitionsContext>
    </QueryProvider>,
  );
  const pages = screen.getByRole("complementary", { name: "Form pages" });
  fireEvent.click(within(pages).getByRole("button", { name: page }));
};

/** A list opens and places itself after the click. */
const press = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element);
  });
const control = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

test("a subagent shows a failed read of the models, and Retry brings the models and efforts", async () => {
  openRuntimePage(
    createFormState({ kind: "subagent", level: "user", runtimes: ["codex"] }),
    "Codex",
    [FAILED, LOADED],
  );
  expect(await screen.findByText(FAILURE)).toBeTruthy();
  expect(control("Reasoning effort").textContent).toBe("Default");

  await press(control("Retry"));
  await waitFor(() => expect(screen.queryByText(FAILURE)).toBeNull());
  expect(control("Reasoning effort").disabled).toBe(false);
  await press(control("Model"));
  expect(screen.getByRole("option", { name: "GPT X" })).toBeTruthy();
});

test("a pick of the current model keeps its effort when the models did not load", async () => {
  openRuntimePage(
    {
      ...createFormState({ kind: "subagent", level: "user", runtimes: ["codex"] }),
      models: { codex: { model: "gpt-x", effort: "high" } },
    },
    "Codex",
    [FAILED],
  );
  await screen.findByText(FAILURE);
  await press(control("Model"));
  await press(screen.getByRole("option", { name: "gpt-x" }));
  expect(control("Reasoning effort").textContent).toBe("high");
});

test("the model option of a Claude skill shows a failed read of the models", async () => {
  openRuntimePage(
    createFormState({ kind: "skill", level: "user", runtimes: ["claude"] }),
    "Claude",
    [FAILED, LOADED],
  );
  expect(await screen.findByText(FAILURE)).toBeTruthy();
  await press(control("Retry"));
  await waitFor(() => expect(control("Model")).toBeTruthy());
  expect(screen.queryByText(FAILURE)).toBeNull();
});

test.each([
  { name: "a repository offers", workspace: checkout, offersLevels: true },
  {
    name: "No project does not offer",
    workspace: workspaceAccessRef(UNUSED_NO_PROJECT_WORKSPACE, TEST_RUNNER_ID),
    offersLevels: false,
  },
])("$name a choice of the level", ({ workspace, offersLevels }) => {
  if (workspace === null) throw new Error("The workspace is not ready.");
  openRuntimePage(
    createFormState({ kind: "subagent", level: "user", runtimes: ["codex"] }),
    "General",
    [LOADED],
    workspace,
  );
  for (const name of ["User", "Repository"])
    expect(screen.queryByRole("radio", { name: new RegExp(`^${name}`) }) !== null).toBe(
      offersLevels,
    );
});
