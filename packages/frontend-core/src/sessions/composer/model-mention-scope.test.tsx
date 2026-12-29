import "../../test-support/dom-environment";
import { seedTestRunner } from "../../test-support/runner-fixture";
import { expect, mock, test } from "bun:test";
import {
  REMOTE_SESSION_MENTIONS_CAPABILITY,
  REMOTE_SUBAGENTS_CAPABILITY,
} from "@openducktor/contracts";
import { renderHook, waitFor } from "@testing-library/react";
import { WorkspaceScopeContext } from "../../app-state/app-state-contexts";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import {
  createModelMentionSegment,
  createSessionMentionSegment,
} from "../../drafts/agent-chat-composer-draft";
import {
  createHostRuntimeStatusContextValue,
  createRuntimeCatalogFixture,
  createWorkspaceRecordFixture,
} from "../../test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import { HostRuntimeStatusContext } from "../session-contexts";
import { useModelMentionResults, useModelMentionDisplay } from "./model-mentions";
import {
  useSessionMentionResults,
  useSessionMentionScope,
  useSessionMentionSource,
} from "./session-mentions";

const target = {
  runtimeKind: "claude",
  runtimeProfileId: "claude",
  providerId: "provider",
  modelId: "opus",
} as const;
const workspace = createWorkspaceRecordFixture();
const { workspaceId } = workspace;
const draft = {
  segments: [
    createModelMentionSegment(target, "model"),
    createSessionMentionSegment(
      { workspaceId, kind: "workspace", workspaceSessionId: "saved" },
      "Saved",
      "session",
    ),
  ],
  attachments: [],
};

const setup = (capabilities: string[]) => {
  const directory = mock(async () => ({ entries: [], nextCursor: null, total: 0 }));
  const load = mock(async () =>
    createRuntimeCatalogFixture({
      models: {
        models: [
          {
            id: "opus",
            providerName: "Provider",
            providerId: "provider",
            modelId: "opus",
            modelName: "Opus",
            variants: [],
          },
        ],
        defaultModelsByProvider: {},
      },
    }),
  );
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      hasCapability: (capability) => capabilities.includes(capability),
      client: { agentRuntimeLoadCatalog: load, sessionDirectoryList: directory },
    }),
  });
  seedTestRunner(connection.queryClient);
  let status = createHostRuntimeStatusContextValue({
    snapshot: null,
    statusByKind: {},
    isLoading: true,
    isCurrent: false,
  });
  const view = renderHook(
    () => {
      const scope = useSessionMentionScope(workspaceId, null, "/repo/task");
      return {
        models: useModelMentionResults(scope, "opus:claude"),
        unavailable: useModelMentionDisplay(scope, target)?.unavailable ?? false,
        sessions: useSessionMentionResults(scope, "opus:claude"),
        ...useSessionMentionSource(scope, draft),
      };
    },
    {
      wrapper: ({ children }) => (
        <ClientConnectionProvider connection={connection}>
          <WorkspaceScopeContext value={{ workspaces: [workspace], activeWorkspace: workspace }}>
            <HostRuntimeStatusContext value={status}>{children}</HostRuntimeStatusContext>
          </WorkspaceScopeContext>
        </ClientConnectionProvider>
      ),
    },
  );
  return {
    load,
    directory,
    current: () => view.result.current,
    update(next: typeof status) {
      status = next;
      view.rerender();
    },
    close() {
      view.unmount();
      connection.dispose();
    },
  };
};

test.each([true, false])(
  "restored models wait for a runtime snapshot (session mentions %s)",
  async (sessions) => {
    const h = setup([
      REMOTE_SUBAGENTS_CAPABILITY,
      ...(sessions ? [REMOTE_SESSION_MENTIONS_CAPABILITY] : []),
    ]);
    try {
      expect(h.current().models).toMatchObject({ isLoading: true, notice: null });
      expect(h.current().unavailable).toBe(false);
      expect(h.current().chipDisplays.model).toBeUndefined();
      expect(h.load).not.toHaveBeenCalled();
      // A bridge event can be the only entry until the new host returns its baseline.
      h.update(
        createHostRuntimeStatusContextValue({
          statusByKind: {},
          isCurrent: false,
          isLoading: true,
        }),
      );
      expect(h.current().models).toMatchObject({ isLoading: true, notice: null, error: null });
      expect(h.current().unavailable).toBe(false);
      expect(h.current().chipDisplays.model).toBeUndefined();
      expect(h.load).not.toHaveBeenCalled();
      h.update(createHostRuntimeStatusContextValue());
      await waitFor(() => expect(h.current().models.items).toMatchObject([{ target }]));
      expect(h.current().unavailable).toBe(false);
      expect(h.current().chipDisplays.model).toEqual({
        label: "Opus",
        unavailable: false,
      });
      if (sessions) {
        expect(h.current().resolvePastedText).not.toBeNull();
        expect(h.directory).toHaveBeenCalled();
      } else {
        expect(h.current().resolvePastedText).toBeNull();
        expect(h.current().sessions).toEqual({ entries: [], error: null, isPending: false });
        expect(h.directory).not.toHaveBeenCalled();
      }
      h.update(createHostRuntimeStatusContextValue({ statusByKind: {} }));
      expect(h.current().unavailable).toBe(true);
      expect(h.current().chipDisplays.model?.unavailable).toBe(true);
      expect(h.current().models.notice).toContain("Enable models");
    } finally {
      h.close();
    }
  },
);

test("a failed first snapshot reports the read error without marking a saved choice unavailable", () => {
  const h = setup([REMOTE_SUBAGENTS_CAPABILITY]);
  try {
    h.update(
      createHostRuntimeStatusContextValue({
        statusByKind: {},
        isCurrent: false,
        readError: "Reconnect the host.",
      }),
    );
    expect(h.current().models).toMatchObject({
      isLoading: false,
      notice: null,
      error: expect.stringContaining("Reconnect the host."),
    });
    expect(h.current().unavailable).toBe(false);
    h.update(
      createHostRuntimeStatusContextValue({
        statusByKind: {},
        isCurrent: false,
        readError: "Reconnect the host.",
        isRefreshing: true,
      }),
    );
    expect(h.current().models).toMatchObject({ isLoading: true, error: null, notice: null });
    expect(h.current().chipDisplays.model).toBeUndefined();
    expect(h.load).not.toHaveBeenCalled();
  } finally {
    h.close();
  }
});

test("session mentions without subagents do not read model catalogs", () => {
  const h = setup([REMOTE_SESSION_MENTIONS_CAPABILITY]);
  try {
    h.update(createHostRuntimeStatusContextValue());
    expect(h.current().resolvePastedText).not.toBeNull();
    expect(h.current().models).toMatchObject({ isLoading: false, items: [], notice: null });
    expect(h.current().unavailable).toBe(false);
    expect(h.load).not.toHaveBeenCalled();
  } finally {
    h.close();
  }
});
