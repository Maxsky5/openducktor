import "@openducktor/frontend-core/test-support/dom-environment";
import { testWorkspaceRecordCheckouts } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import {
  ActiveWorkspaceContext,
  type ActiveWorkspaceContextValue,
  useActiveWorkspaceContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { workspaceListQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { createWorkspaceRecordFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, renderHook } from "@testing-library/react";
import { createElement, type PropsWithChildren, type ReactElement, useMemo, useState } from "react";
import { useMobileWorkspaces, WorkspaceSelectionProvider } from "./workspace-selection";

const workspaces = [
  createWorkspaceRecordFixture({
    workspaceId: "a",
    workspaceName: "A",
    checkouts: testWorkspaceRecordCheckouts("/repos/a"),
  }),
  createWorkspaceRecordFixture({
    workspaceId: "b",
    workspaceName: "B",
    checkouts: testWorkspaceRecordCheckouts("/repos/b"),
  }),
];

function ActiveWorkspaceHost({ children }: PropsWithChildren): ReactElement {
  const [activeWorkspace, setActiveWorkspace] =
    useState<ActiveWorkspaceContextValue["activeWorkspace"]>(null);
  const value = useMemo(() => ({ activeWorkspace, setActiveWorkspace }), [activeWorkspace]);
  return createElement(ActiveWorkspaceContext.Provider, { value }, children);
}

describe("WorkspaceSelectionProvider", () => {
  test("makes a chosen workspace active in the first render that shows it", async () => {
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(workspaceListQueryOptions().queryKey, workspaces);
    const wrapper = ({ children }: PropsWithChildren) =>
      createElement(
        ClientConnectionProvider,
        { connection },
        createElement(
          ActiveWorkspaceHost,
          null,
          createElement(WorkspaceSelectionProvider, null, children),
        ),
      );
    const renders: { selected: string | null; active: string | null }[] = [];
    const { result, unmount } = renderHook(
      () => {
        const selection = useMobileWorkspaces();
        const { activeWorkspace } = useActiveWorkspaceContext();
        renders.push({
          selected: selection.selectedWorkspace?.workspaceId ?? null,
          active: activeWorkspace?.workspaceId ?? null,
        });
        return selection;
      },
      { wrapper },
    );
    try {
      expect(renders.at(-1)).toEqual({ selected: "a", active: "a" });

      renders.length = 0;
      act(() => result.current.selectWorkspace("b"));

      expect(renders.find((render) => render.selected === "b")).toEqual({
        selected: "b",
        active: "b",
      });

      // A Reopen keeps the function of an earlier render. The selected workspace renders nothing.
      renders.length = 0;
      act(() => result.current.selectWorkspace("b"));
      expect(renders).toEqual([]);
    } finally {
      unmount();
      await connection.dispose();
    }
  });
});
