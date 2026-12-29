import { builtinCompiledCatalogFixture } from "@openducktor/frontend-core/test-support/workflow-fixtures";
import type { EditorEnvironment } from "./editor-context";
import type { EditorCheckContext } from "./model/editor-derivation";
import type { EditorStore } from "./model/editor-store";
import { createViewOf } from "./use-editor-derivation";

/** The checks of an editor whose host has no other workflow. */
export const EDITOR_CHECK_CONTEXT: EditorCheckContext = {
  roles: builtinCompiledCatalogFixture.roles,
  otherWorkflows: [],
  takenWorkflowIds: new Set(),
  sharedStateIds: new Set(),
  sharedStates: new Map(),
};

/** The environment of an unpublished workflow, for a test that renders a part of the editor. */
export const editorEnvironmentFixture = (
  store: EditorStore,
  overrides: Partial<EditorEnvironment> = {},
): EditorEnvironment => ({
  store,
  viewOf: createViewOf(EDITOR_CHECK_CONTEXT, true),
  catalogRoles: [],
  roles: { newRole: () => {}, editRole: () => {}, duplicateRole: () => {} },
  published: false,
  takenWorkflowIds: new Set(),
  sharedStates: new Map(),
  ...overrides,
});
