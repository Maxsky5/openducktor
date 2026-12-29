import {
  buildAgentStudioSelectionQueryUpdateFromState,
  toAgentStudioSessionlessRoleSelection,
} from "../shell/agent-studio-selection-state";
import { describe, expect, mock, test } from "bun:test";
import type { WorkspaceAgentStudioState } from "@openducktor/contracts";
import { useLayoutEffect } from "react";
import type { NavigateOptions, SetURLSearchParams } from "react-router";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { useAgentStudioQuerySync } from "./use-agent-studio-query-sync";

const emptySearchParams = new URLSearchParams();
const noopSetSearchParams: SetURLSearchParams = () => {};

type HookArgs = {
  activeWorkspaceId: string | null;
  enabled?: boolean;
  agentStudioState: WorkspaceAgentStudioState | null;
  searchParams?: URLSearchParams;
  locationKey?: string;
  locationState?: unknown;
  navigationType?: Parameters<typeof useAgentStudioQuerySync>[0]["navigationType"];
  isLoadingAgentStudioState?: boolean;
  agentStudioStateError?: Error | null;
  onRender?: (state: ReturnType<typeof useAgentStudioQuerySync>) => void;
  onCommit?: (state: ReturnType<typeof useAgentStudioQuerySync>) => void;
  setSearchParams?: SetURLSearchParams;
};

const useHookHarness = ({
  activeWorkspaceId,
  enabled = true,
  agentStudioState,
  searchParams = emptySearchParams,
  locationKey = "location-1",
  locationState,
  navigationType = "REPLACE",
  isLoadingAgentStudioState = false,
  agentStudioStateError = null,
  onRender,
  onCommit,
  setSearchParams = noopSetSearchParams,
}: HookArgs) => {
  const state = useAgentStudioQuerySync({
    enabled,
    activeWorkspaceId,
    agentStudioState,
    isLoadingAgentStudioState,
    agentStudioStateError,
    locationKey,
    locationState,
    navigationType,
    searchParams,
    setSearchParams,
  });
  onRender?.(state);
  useLayoutEffect(() => {
    onCommit?.(state);
  });
  return state;
};

const createHookHarness = (initialProps: HookArgs) =>
  createSharedHookHarness(useHookHarness, initialProps);

describe("useAgentStudioQuerySync", () => {
  test("updates and follows the task address before a workspace is selected", async () => {
    const setSearchParams = mock<SetURLSearchParams>(() => {});
    const props: HookArgs = {
      activeWorkspaceId: null,
      agentStudioState: null,
      searchParams: new URLSearchParams("task=task-1&agent=build"),
      setSearchParams,
    };
    const harness = createHookHarness(props);
    try {
      await harness.mount();
      expect(harness.getLatest()).toMatchObject({ taskIdParam: "task-1", roleFromQuery: "build" });
      await harness.run((state) => state.updateQuery({ session: "session-1" }));

      const [search, options] = setSearchParams.mock.calls.at(-1) ?? [];
      expect(search).toBeInstanceOf(URLSearchParams);
      expect(String(search)).toBe("task=task-1&session=session-1&agent=build");
      expect(options).toMatchObject({ replace: true });

      await harness.update({
        ...props,
        locationKey: "location-2",
        navigationType: "POP",
        searchParams: new URLSearchParams("task=task-2&session=session-2&agent=planner"),
      });
      expect(harness.getLatest()).toMatchObject({
        taskIdParam: "task-2",
        sessionExternalIdParam: "session-2",
        roleFromQuery: "planner",
      });
    } finally {
      await harness.unmount();
    }
  });

  test.each(["same-address", "new-view"] as const)(
    "a fresh role keeps its intent on its own router entry: %s",
    async (mode) => {
      const writes: Array<{ search: URLSearchParams; options: NavigateOptions | undefined }> = [];
      const props: HookArgs = {
        activeWorkspaceId: "repo-a",
        agentStudioState: null,
        searchParams: new URLSearchParams(
          mode === "same-address"
            ? "task=task-a&agent=build"
            : "task=task-a&session=native-a&agent=planner",
        ),
        locationState: { notification: "kept" },
        setSearchParams: (next, options) => {
          if (!(next instanceof URLSearchParams)) throw new Error("Expected search params");
          writes.push({ search: next, options });
        },
      };
      const h = createHookHarness(props);
      try {
        await h.mount();
        if (mode === "new-view") {
          await h.run((state) =>
            state.updateQuery({
              session: "native-b",
              agent: "planner",
            }),
          );
        }
        await h.run((state) =>
          state.updateQuery({ session: undefined, agent: "build", keepSessionless: true }),
        );
        const fresh = writes.at(-1);
        if (!fresh) throw new Error("Expected a fresh-role router write");
        expect(fresh.search.get("session")).toBeNull();
        expect(fresh.options?.state.notification).toBe("kept");
        if (mode === "new-view") {
          const earlier = writes[0];
          if (!earlier) throw new Error("Expected the earlier session write");
          await h.update({
            ...props,
            searchParams: earlier.search,
            locationState: earlier.options?.state,
          });
          expect(h.getLatest().sessionExternalIdParam).toBe("native-b");
        }
        await h.unmount();
        const freshView = createHookHarness({
          ...props,
          searchParams: fresh.search,
          locationState: fresh.options?.state,
        });
        try {
          await freshView.mount();
          expect(freshView.getLatest().keepSessionlessParam).toBe(true);
          expect(freshView.getLatest().sessionExternalIdParam).toBeNull();
          await freshView.run((state) =>
            state.updateQuery(
              buildAgentStudioSelectionQueryUpdateFromState({
                ...toAgentStudioSessionlessRoleSelection({ taskId: "task-a", role: "build" }),
                keepSessionless: false,
              }),
            ),
          );
          const ordinary = writes.at(-1);
          if (!ordinary) throw new Error("Expected an ordinary-role router write");
          expect(ordinary.options?.state.sessionlessTask).toBeUndefined();
          await freshView.update({
            ...props,
            searchParams: ordinary.search,
            locationState: ordinary.options?.state,
          });
          expect(freshView.getLatest().keepSessionlessParam).toBe(false);
        } finally {
          await freshView.unmount();
        }
      } finally {
        await h.unmount();
      }
    },
  );

  test("a hidden task drops its outbound request and ignores callbacks from its last visit", async () => {
    const writes: URLSearchParams[] = [];
    const props: HookArgs = {
      activeWorkspaceId: "repo-a",
      agentStudioState: null,
      searchParams: new URLSearchParams("task=task-a&session=session-a&agent=planner"),
      setSearchParams: (next) => {
        if (!(next instanceof URLSearchParams)) throw new Error("Expected search params");
        writes.push(next);
      },
    };
    const h = createHookHarness(props);
    try {
      await h.mount();
      const update = h.getLatest().updateQuery;
      await h.run(() => update({ task: "task-b", session: "session-b" }));
      expect(writes.at(-1)?.get("task")).toBe("task-b");
      await h.update({ ...props, enabled: false });
      await h.run(() => update({ task: "task-c", session: "session-c" }));
      await h.update({ ...props, enabled: true });
      expect(writes).toHaveLength(1);
      await h.run(() => h.getLatest().updateQuery({ agent: "qa" }));
      expect(writes.at(-1)?.get("task")).toBe("task-a");
      expect(writes.at(-1)?.get("session")).toBe("session-a");
    } finally {
      await h.unmount();
    }
  });

  test("restores the host-owned workspace snapshot", async () => {
    const renders: ReturnType<typeof useAgentStudioQuerySync>[] = [];
    const searchWrites: string[] = [];
    const writeSearchParams: SetURLSearchParams = (next) => {
      searchWrites.push(String(next));
    };
    const harness = createHookHarness({
      activeWorkspaceId: "repo-a",
      agentStudioState: {
        openTaskIds: ["task-a"],
        activeTask: {
          taskId: "task-a",
          role: "planner",
          externalSessionId: "session-a",
        },
      },
      onRender: (state) => renders.push(state),
      setSearchParams: writeSearchParams,
    });

    await harness.mount();
    await harness.waitFor((state) => state.isWorkspaceStateLoaded);

    expect(renders[0]?.taskIdParam).toBe("task-a");
    expect(renders[0]?.isWorkspaceRestorePending).toBeFalse();
    expect(searchWrites).toEqual(["task=task-a&session=session-a&agent=planner"]);
    expect(harness.getLatest().taskIdParam).toBe("task-a");
    expect(harness.getLatest().sessionExternalIdParam).toBe("session-a");
    expect(harness.getLatest().roleFromQuery).toBe("planner");
    expect(harness.getLatest().isWorkspaceRestorePending).toBeFalse();
    await harness.unmount();
  });

  test("keeps the task and session of the URL over the saved workspace selection", async () => {
    const setSearchParams = mock<SetURLSearchParams>(() => {});
    const harness = createHookHarness({
      activeWorkspaceId: "repo-a",
      agentStudioState: {
        openTaskIds: ["task-saved"],
        activeTask: {
          taskId: "task-saved",
          role: "planner",
          externalSessionId: "session-saved",
        },
      },
      searchParams: new URLSearchParams("task=task-url&session=native&agent=qa"),
      setSearchParams,
    });

    try {
      await harness.mount();

      expect(harness.getLatest()).toMatchObject({
        taskIdParam: "task-url",
        sessionExternalIdParam: "native",
        roleFromQuery: "qa",
        isNavigationPending: false,
      });
      expect(setSearchParams).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("keeps an explicit URL selection while a different workspace selection loads", async () => {
    const props: HookArgs = {
      activeWorkspaceId: "repo-a",
      agentStudioState: null,
      isLoadingAgentStudioState: true,
      searchParams: new URLSearchParams("task=task-url&session=session-url&agent=qa"),
    };
    const harness = createHookHarness(props);
    const selection = {
      taskIdParam: "task-url",
      sessionExternalIdParam: "session-url",
      roleFromQuery: "qa",
      isWorkspaceRestorePending: false,
    };
    try {
      await harness.mount();
      expect(harness.getLatest()).toMatchObject(selection);
      await harness.update({
        ...props,
        agentStudioState: {
          openTaskIds: ["task-saved"],
          activeTask: { taskId: "task-saved", role: "planner" },
        },
        isLoadingAgentStudioState: false,
      });
      await harness.waitFor((state) => state.isWorkspaceStateLoaded);
      expect(harness.getLatest()).toMatchObject(selection);
    } finally {
      await harness.unmount();
    }
  });

  test("commits a new workspace's direct session without clearing it or showing the old selection", async () => {
    const commits: ReturnType<typeof useAgentStudioQuerySync>[] = [];
    const writes: string[] = [];
    const harness = createHookHarness({
      activeWorkspaceId: "repo-a",
      agentStudioState: null,
      searchParams: new URLSearchParams("workspace=repo-a&task=task-a&session=session-a&agent=qa"),
      onCommit: (state) => commits.push(state),
      setSearchParams: (next) => writes.push(String(next)),
    });

    try {
      await harness.mount();
      commits.length = 0;
      await harness.update({
        activeWorkspaceId: "repo-b",
        agentStudioState: null,
        isLoadingAgentStudioState: true,
        searchParams: new URLSearchParams(
          "workspace=repo-b&task=task-b&session=session-b&agent=build",
        ),
        onCommit: (state) => commits.push(state),
        setSearchParams: (next) => writes.push(String(next)),
      });

      expect(harness.getLatest().taskIdParam).toBe("task-b");
      expect(harness.getLatest().sessionExternalIdParam).toBe("session-b");
      expect(harness.getLatest().isWorkspaceRestorePending).toBeFalse();
      expect(commits.length).toBeGreaterThan(0);
      expect(
        commits.every(
          (state) => state.taskIdParam === "task-b" && !state.isWorkspaceRestorePending,
        ),
      ).toBeTrue();
      expect(writes).toEqual([]);
    } finally {
      await harness.unmount();
    }
  });

  test("clears the prior workspace before restoring the next snapshot", async () => {
    const harness = createHookHarness({
      activeWorkspaceId: "repo-a",
      agentStudioState: {
        openTaskIds: ["task-a"],
        activeTask: { taskId: "task-a", role: "spec" },
      },
    });

    await harness.mount();
    await harness.waitFor((state) => state.taskIdParam === "task-a");
    await harness.update({
      activeWorkspaceId: "repo-b",
      agentStudioState: {
        openTaskIds: ["task-b"],
        activeTask: { taskId: "task-b", role: "build" },
      },
    });
    await harness.waitFor((state) => state.taskIdParam === "task-b");

    expect(harness.getLatest().sessionExternalIdParam).toBeNull();
    expect(harness.getLatest().roleFromQuery).toBe("build");
    await harness.unmount();
  });
});
