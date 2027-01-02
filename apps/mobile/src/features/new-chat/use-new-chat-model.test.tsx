import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  DEFAULT_AGENT_RUNTIMES,
  type HostRuntimeSnapshot,
} from "@openducktor/contracts";
import {
  RuntimeDefinitionsContext,
  type RuntimeDefinitionsContextValue,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { testWorkspaceCheckout } from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  createHostMcpBridgeStatusFixture,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createRuntimeCatalogFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { useWorkspaceSessionCreateModel } from "@openducktor/frontend-core/workspace-sessions/create/use-workspace-session-create-model";
import type { PropsWithChildren, ReactElement } from "react";
import { toNewChatModel } from "./use-new-chat-model";

const defaultModel = {
  runtimeKind: "codex",
  runtimeProfileId: "codex:work",
  providerId: "openai",
  modelId: "gpt-5",
} as const;

const definitions: RuntimeDefinitionsContextValue = {
  runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
  availableRuntimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
  agentRuntimes: DEFAULT_AGENT_RUNTIMES,
  isLoadingRuntimeDefinitions: false,
  runtimeDefinitionsError: null,
  refreshRuntimeDefinitions: async () => [CODEX_RUNTIME_DESCRIPTOR],
  isLoadingRuntimeSettings: false,
  runtimeSettingsError: null,
  hasRuntimeSettingsSnapshot: true,
  refreshRuntimeSettings: async () => {},
  loadRepoRuntimeCatalog: async () =>
    createRuntimeCatalogFixture({ models: { models: [], defaultModelsByProvider: {} } }),
  loadRepoRuntimeFileSearch: async () => [],
};

const ready = createHostRuntimeStatusFixture({ kind: "codex" });
const disabled = createHostRuntimeStatusFixture({
  kind: "codex",
  enabled: false,
  state: "disabled",
});
const profile = { runtimeKind: "codex", removed: false, revision: 1 } as const;
const snapshotWithDisabledWork: HostRuntimeSnapshot = {
  hostInstanceId: "host-1",
  runtimes: [ready],
  runtimeProfiles: [
    { ...profile, id: "codex", name: "Default", status: ready },
    { ...profile, id: "codex:work", name: "Work", status: disabled },
  ],
  mcpBridge: createHostMcpBridgeStatusFixture(),
};

const renderNewChatModel = (
  runtimeStatus: ReturnType<typeof createHostRuntimeStatusContextValue>,
) => {
  const connection = createTestClientConnection();
  const wrapper = ({ children }: PropsWithChildren): ReactElement => (
    <ClientConnectionProvider connection={connection}>
      <RuntimeDefinitionsContext value={definitions}>
        <HostRuntimeStatusContext value={runtimeStatus}>{children}</HostRuntimeStatusContext>
      </RuntimeDefinitionsContext>
    </ClientConnectionProvider>
  );
  return createHookHarness(
    () =>
      toNewChatModel(
        useWorkspaceSessionCreateModel(testWorkspaceCheckout("/repo"), defaultModel),
        defaultModel,
        { pending: false, error: null },
      ),
    undefined,
    { wrapper },
  );
};

describe("new chat model", () => {
  test("says that the runtime profile of the Default Model is disabled", async () => {
    const harness = renderNewChatModel(
      createHostRuntimeStatusContextValue({ snapshot: snapshotWithDisabledWork }),
    );
    try {
      await harness.mount();
      await harness.waitFor((model) => !model.isLoading);

      expect(harness.getLatest().state.kind).toBe("runtime_unavailable");
      expect(harness.getLatest().error).toBe(
        "Codex · Work runtime is disabled. Enable it in Settings > Runtimes. Or choose a model of another runtime.",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("names a runtime profile that the runner does not have", async () => {
    const harness = renderNewChatModel(
      createHostRuntimeStatusContextValue({
        snapshot: {
          ...snapshotWithDisabledWork,
          runtimeProfiles: [{ ...profile, id: "codex", name: "Default", status: ready }],
        },
      }),
    );
    try {
      await harness.mount();
      await harness.waitFor((model) => model.error !== null);
      expect(harness.getLatest().state.kind).toBe("disabled");
      expect(harness.getLatest().error).toContain("which is not available on this runner.");
    } finally {
      await harness.unmount();
    }
  });

  test("loads until the host reports the runtime profiles", async () => {
    const harness = renderNewChatModel(
      createHostRuntimeStatusContextValue({
        snapshot: null,
        isCurrent: false,
        isLoading: true,
        statusByKind: {},
        profilesById: {},
      }),
    );
    try {
      await harness.mount();
      expect(harness.getLatest().state.kind).toBe("loading");
      expect(harness.getLatest().error).toBeNull();
    } finally {
      await harness.unmount();
    }
  });
});
