import { describe, expect, test } from "bun:test";
import { newWorkflowDocument } from "@openducktor/workflows";
import { act, renderHook } from "@testing-library/react";
import { createEditorStore } from "./model/editor-store";
import { useEditorRoleCommands } from "./use-editor-role-commands";

const storeOf = () =>
  createEditorStore(
    {
      workflowId: "flow",
      document: newWorkflowDocument("flow", "Flow"),
      readOnly: false,
      hasDraft: true,
      viewPositions: {},
    },
    { saveDraft: async (workflowId) => ({ workflowId }) },
  );

describe("useEditorRoleCommands", () => {
  test("hides the role form after a version switch gives the editor another store", () => {
    const draft = storeOf();
    const view = renderHook(({ store }) => useEditorRoleCommands(store, []), {
      initialProps: { store: draft },
    });
    act(() => view.result.current.roles.newRole());
    expect(view.result.current.roleDialog).not.toBeNull();

    // A save of this form would bind the new role in the store that the editor no longer shows.
    view.rerender({ store: storeOf() });

    expect(view.result.current.roleDialog).toBeNull();
  });
});
