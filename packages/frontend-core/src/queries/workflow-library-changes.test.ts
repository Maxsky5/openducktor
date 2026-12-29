import "../test-support/dom-environment";
import { sharedRepoFilesQueryKeys } from "./shared-repo-files";
import { testRunnerWorkspace } from "../test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import { QueryObserver, type QueryKey } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../connection/client-connection-react";
import type { WorkflowLibraryChangeListener } from "../connection/host-connection";
import { connectionReconnectedEvent } from "../recovery/connection-control-events";
import {
  builtinWorkflowCatalogFixture,
  builtinWorkspaceWorkflowFixture,
} from "../test-support/workflow-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import { autopilotQueryKeys } from "./autopilot";
import { taskQueryKeys } from "./tasks";
import {
  observeWorkflowLibraryChanges,
  recordOwnWorkflowDraftSave,
  useWorkflowLibraryChanges,
  type WorkflowLibraryChange,
} from "./workflow-library-changes";
import { workflowLibraryQueryKeys } from "./workflow-library";
import {
  workflowCatalogQueryOptions,
  workflowQueryKeys,
  workspaceWorkflowQueryOptions,
} from "./workflows";
import { workspaceQueryKeys } from "./workspace";

const scope = { workspaceId: "repo" };
const reviewKey = sharedRepoFilesQueryKeys.review(testRunnerWorkspace(scope.workspaceId));
const selectedSettings = workspaceQueryKeys.settingsSnapshot(testRunnerWorkspace().runnerId);
const libraryKey = workflowLibraryQueryKeys.versions("alpha");

const setup = async () => {
  const reads = { catalog: 0, context: 0 };
  let emit: WorkflowLibraryChangeListener = () => {
    throw new Error("The observer did not subscribe.");
  };
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      client: {
        workflowCatalogGet: async () => {
          reads.catalog += 1;
          return structuredClone(builtinWorkflowCatalogFixture);
        },
        workspaceWorkflowGet: async () => {
          reads.context += 1;
          return structuredClone(builtinWorkspaceWorkflowFixture);
        },
      },
      subscribeWorkflowLibraryChanges: async (listener) => {
        emit = listener;
        return () => {};
      },
    }),
  });
  const { queryClient } = connection;
  await queryClient.fetchQuery(workflowCatalogQueryOptions());
  await queryClient.fetchQuery(workspaceWorkflowQueryOptions(scope));
  for (const key of [
    libraryKey,
    reviewKey,
    selectedSettings,
    workspaceQueryKeys.settingsSnapshot(),
    workspaceQueryKeys.repoConfig(scope.workspaceId),
    autopilotQueryKeys.settings(),
    taskQueryKeys.repoData(scope),
  ])
    queryClient.setQueryData(key, {});
  const stop = observeWorkflowLibraryChanges(queryClient);
  // The subscription resolves in a microtask.
  await Promise.resolve();
  const stale = (key: QueryKey) => queryClient.getQueryState(key)?.isInvalidated;
  return {
    connection,
    queryClient,
    reads,
    emit: (event: Parameters<typeof emit>[0]) => emit(event),
    stale,
    stop,
  };
};

describe("workflow library changes", () => {
  // An older host sends no scope. Both forms mean a commit.
  test.each([
    ["a commit event", { scope: "commit" } as const],
    ["an event without a scope", {}],
  ])(
    "%s marks the workflow, library, and settings reads stale and reads the observed ones",
    async (_label, event) => {
      const h = await setup();
      const observer = new QueryObserver(h.queryClient, workspaceWorkflowQueryOptions(scope));
      const unsubscribe = observer.subscribe(() => {});
      try {
        expect(h.reads).toEqual({ catalog: 1, context: 1 });
        await h.emit(event);
        // The board observes its workspace read, which reads the stale catalog too.
        expect(h.reads).toEqual({ catalog: 2, context: 2 });
        expect(h.stale(workflowQueryKeys.catalog)).toBe(false);
        expect(h.stale(workflowQueryKeys.workspace(scope))).toBe(false);
        expect(h.stale(libraryKey)).toBe(true);
        expect(h.stale(reviewKey)).toBe(true);
        expect(h.stale(selectedSettings)).toBe(true);
        expect(h.stale(workspaceQueryKeys.settingsSnapshot())).toBe(true);
        expect(h.stale(workspaceQueryKeys.repoConfig(scope.workspaceId))).toBe(true);
        expect(h.stale(autopilotQueryKeys.settings())).toBe(true);
        // Task cards resolve again against the new catalog, so role changes reach them.
        expect(h.stale(taskQueryKeys.repoData(scope))).toBe(true);
      } finally {
        unsubscribe();
        h.stop();
        await h.connection.dispose();
      }
    },
  );

  test("a draft write marks the list and the draft reads of its workflow stale", async () => {
    const h = await setup();
    const draftKeys = [
      workflowLibraryQueryKeys.list,
      workflowLibraryQueryKeys.document("alpha", null),
      workflowLibraryQueryKeys.taskMoves("alpha", "draft"),
    ];
    for (const key of draftKeys) h.queryClient.setQueryData(key, {});
    try {
      await h.emit({ scope: "draft", workflowId: "alpha", draftUpdatedAtMs: 20 });
      for (const key of draftKeys) expect(h.stale(key)).toBe(true);
      expect(h.stale(libraryKey)).toBe(false);
      expect(h.stale(reviewKey)).toBe(false);
      expect(h.stale(workflowQueryKeys.catalog)).toBe(false);
      expect(h.stale(workflowQueryKeys.workspace(scope))).toBe(false);
      expect(h.stale(taskQueryKeys.repoData(scope))).toBe(false);
      expect(h.stale(workspaceQueryKeys.settingsSnapshot())).toBe(false);
      expect(h.stale(workspaceQueryKeys.repoConfig(scope.workspaceId))).toBe(false);
      expect(h.stale(autopilotQueryKeys.settings())).toBe(false);
      expect(h.reads).toEqual({ catalog: 1, context: 1 });
    } finally {
      h.stop();
      await h.connection.dispose();
    }
  });

  test("the echo of an own draft save marks nothing stale, also before the save result", async () => {
    const h = await setup();
    h.queryClient.setQueryData(workflowLibraryQueryKeys.list, {});
    const saved = { workflowId: "alpha", draftUpdatedAtMs: 20 };
    try {
      await recordOwnWorkflowDraftSave(h.queryClient, "alpha", Promise.resolve(saved), {
        createsDraft: false,
      });
      await h.emit({ scope: "draft", ...saved });
      expect(h.stale(workflowLibraryQueryKeys.list)).toBe(false);

      let finish = (_result: typeof saved): void => {};
      const running = new Promise<typeof saved>((resolve) => {
        finish = resolve;
      });
      void recordOwnWorkflowDraftSave(h.queryClient, "alpha", running, { createsDraft: false });
      const echo = h.emit({ scope: "draft", workflowId: "alpha", draftUpdatedAtMs: 30 });
      finish({ workflowId: "alpha", draftUpdatedAtMs: 30 });
      await echo;
      expect(h.stale(workflowLibraryQueryKeys.list)).toBe(false);

      // The echo of a recorded save comes once. A later write with the same time is another one.
      await h.emit({ scope: "draft", ...saved });
      expect(h.stale(workflowLibraryQueryKeys.list)).toBe(true);
    } finally {
      h.stop();
      await h.connection.dispose();
    }
  });

  test("the own save that creates a draft marks the library list stale once", async () => {
    const h = await setup();
    h.queryClient.setQueryData(workflowLibraryQueryKeys.list, {});
    const saved = { workflowId: "alpha", draftUpdatedAtMs: 20 };
    try {
      await recordOwnWorkflowDraftSave(h.queryClient, "alpha", Promise.resolve(saved), {
        createsDraft: true,
      });
      // The list now says which workflows have a draft. Its echo still reads nothing more.
      await h.emit({ scope: "draft", ...saved });
      expect(h.stale(workflowLibraryQueryKeys.list)).toBe(true);
    } finally {
      h.stop();
      await h.connection.dispose();
    }
  });

  test("a reconnect with missed events reads the library and settings again and leaves the catalog to recovery", async () => {
    const h = await setup();
    try {
      await h.emit(connectionReconnectedEvent(false, { hostChanged: false, missedEventNames: [] }));
      expect(h.stale(libraryKey)).toBe(false);
      expect(h.stale(reviewKey)).toBe(false);
      await h.emit(connectionReconnectedEvent(true, { hostChanged: false, missedEventNames: [] }));
      expect(h.stale(libraryKey)).toBe(true);
      expect(h.stale(workspaceQueryKeys.settingsSnapshot())).toBe(true);
      expect(h.stale(workflowQueryKeys.catalog)).toBe(false);
      expect(h.stale(workflowQueryKeys.workspace(scope))).toBe(false);
      expect(h.reads).toEqual({ catalog: 1, context: 1 });
    } finally {
      h.stop();
      await h.connection.dispose();
    }
  });

  test("an open view gets each change until it unmounts", async () => {
    const h = await setup();
    const changes: WorkflowLibraryChange[] = [];
    let listeners = 0;
    let emit: WorkflowLibraryChangeListener = () => {};
    h.connection.host.subscribeWorkflowLibraryChanges = async (listener) => {
      listeners += 1;
      emit = listener;
      return () => {
        listeners -= 1;
      };
    };
    try {
      const view = renderHook(
        () => useWorkflowLibraryChanges((change) => void changes.push(change)),
        {
          wrapper: ({ children }: PropsWithChildren) =>
            createElement(ClientConnectionProvider, { connection: h.connection }, children),
        },
      );
      await Promise.resolve();
      await emit({ scope: "draft", workflowId: "alpha", draftUpdatedAtMs: 20 });
      await emit({});
      await emit(connectionReconnectedEvent(true, { hostChanged: false, missedEventNames: [] }));
      await emit(connectionReconnectedEvent(false, { hostChanged: false, missedEventNames: [] }));
      expect(changes).toEqual([
        { kind: "draft", write: { workflowId: "alpha", draftUpdatedAtMs: 20 } },
        { kind: "commit" },
        { kind: "missed" },
      ]);
      expect(listeners).toBe(1);
      view.unmount();
      expect(listeners).toBe(0);
    } finally {
      h.stop();
      await h.connection.dispose();
    }
  });
});
