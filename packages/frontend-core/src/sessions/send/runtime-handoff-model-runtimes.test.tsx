import "../../test-support/dom-environment";
import { expect, test } from "bun:test";
import {
  ANTIGRAVITY_RUNTIME_DESCRIPTOR,
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  DEFAULT_AGENT_RUNTIMES,
  OPENCODE_RUNTIME_DESCRIPTOR,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type HostRuntimeStatus,
} from "@openducktor/contracts";
import type { AgentModelCatalog, AgentRuntimeCatalog } from "@openducktor/core";
import type { PropsWithChildren, ReactElement } from "react";
import {
  RuntimeDefinitionsContext,
  type RuntimeDefinitionsContextValue,
} from "../../app-state/app-state-contexts";
import { HostRuntimeStatusContext } from "../session-contexts";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { IsolatedQueryWrapper } from "../../test-support/isolated-query-wrapper";
import {
  createHostMcpBridgeStatusFixture,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createRuntimeCatalogFixture,
} from "../../test-support/shared-test-fixtures";
import { testWorkspaceCheckout } from "../../test-support/runner-fixture";
import type { HostStatusSnapshot } from "../../types/diagnostics";
import { useHandoffModelRuntimes } from "./runtime-handoff";
import { source } from "../../test-support/runtime-handoff-fixture";

const CHECKOUT = testWorkspaceCheckout("/repo");

const catalog: AgentModelCatalog = {
  models: [
    {
      id: "openai/gpt-5",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5",
      modelName: "GPT 5",
      variants: [],
    },
  ],
  defaultModelsByProvider: {},
};

const runtimeStatuses: HostRuntimeStatus[] = [
  createHostRuntimeStatusFixture({ kind: "opencode" }),
  createHostRuntimeStatusFixture({ kind: "codex" }),
  createHostRuntimeStatusFixture({ kind: "claude" }),
  createHostRuntimeStatusFixture({
    kind: "antigravity",
    enabled: false,
    state: "disabled",
    runtimeId: null,
  }),
];

const snapshot: HostStatusSnapshot = {
  hostInstanceId: "host-1",
  runtimes: runtimeStatuses,
  runtimeProfiles: runtimeStatuses.map((status) => ({
    id: status.kind,
    runtimeKind: status.kind,
    name: RUNTIME_DESCRIPTORS_BY_KIND[status.kind].label,
    removed: false,
    revision: status.revision,
    status,
  })),
  mcpBridge: createHostMcpBridgeStatusFixture(),
};

const definitions: RuntimeDefinitionsContextValue = {
  runtimeDefinitions: [
    OPENCODE_RUNTIME_DESCRIPTOR,
    CODEX_RUNTIME_DESCRIPTOR,
    CLAUDE_RUNTIME_DESCRIPTOR,
    ANTIGRAVITY_RUNTIME_DESCRIPTOR,
  ],
  availableRuntimeDefinitions: [
    OPENCODE_RUNTIME_DESCRIPTOR,
    CODEX_RUNTIME_DESCRIPTOR,
    CLAUDE_RUNTIME_DESCRIPTOR,
  ],
  agentRuntimes: DEFAULT_AGENT_RUNTIMES,
  isLoadingRuntimeDefinitions: false,
  runtimeDefinitionsError: null,
  refreshRuntimeDefinitions: async () => definitions.runtimeDefinitions,
  isLoadingRuntimeSettings: false,
  runtimeSettingsError: null,
  hasRuntimeSettingsSnapshot: true,
  refreshRuntimeSettings: async () => {},
  loadRepoRuntimeCatalog: async (): Promise<AgentRuntimeCatalog> =>
    createRuntimeCatalogFixture({ models: catalog }),
  loadRepoRuntimeFileSearch: async () => [],
};

const createWrapper =
  (hostSnapshot: HostStatusSnapshot) =>
  ({ children }: PropsWithChildren): ReactElement => (
    <IsolatedQueryWrapper>
      <RuntimeDefinitionsContext value={definitions}>
        <HostRuntimeStatusContext
          value={createHostRuntimeStatusContextValue({ snapshot: hostSnapshot })}
        >
          {children}
        </HostRuntimeStatusContext>
      </RuntimeDefinitionsContext>
    </IsolatedQueryWrapper>
  );

const mountHandoffRuntimes = (wrapper: (props: PropsWithChildren) => ReactElement) =>
  createHookHarness(
    () =>
      useHandoffModelRuntimes({
        checkout: CHECKOUT,
        identity: source,
        open: true,
      }),
    undefined,
    { wrapper },
  );

test("a handoff model picker lists no disabled runtime", async () => {
  const harness = mountHandoffRuntimes(createWrapper(snapshot));
  try {
    await harness.mount();
    expect(harness.getLatest().runtimes.map((runtime) => runtime.descriptor.kind)).toEqual([
      "codex",
      "claude",
    ]);
  } finally {
    await harness.unmount();
  }
});

test("a handoff model picker keeps available definitions without a host profile", async () => {
  const snapshotWithoutProfiles: HostStatusSnapshot = {
    hostInstanceId: "host-1",
    runtimes: runtimeStatuses,
    mcpBridge: createHostMcpBridgeStatusFixture(),
  };
  const harness = mountHandoffRuntimes(createWrapper(snapshotWithoutProfiles));
  try {
    await harness.mount();
    expect(harness.getLatest().runtimes.map((runtime) => runtime.descriptor.kind)).toEqual([
      "codex",
      "claude",
    ]);
  } finally {
    await harness.unmount();
  }
});
