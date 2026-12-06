import { type ReactElement, useSyncExternalStore } from "react";
import { taskExecutionSelectedFileKey } from "@/components/features/agents/task-execution-file-explorer-model";
import { useFileTabRegistry } from "@/features/file-tabs/file-tab-registry";
import { editFileTab } from "./file-tab-edits";
import {
  useFileTabsLeaveController,
  useFileTabsLeaveGuard,
} from "@/features/file-tabs/use-file-tabs-leave-controller";

const OWNER_KEY = "test-owner";

/**
 * A file tab of `draft.ts` that registers the leave guard of the page. "Edit draft" gives it
 * unsaved edits. The `draft` output shows the file while it has unsaved edits.
 */
export function DirtyFileTabs({ rootPath }: { rootPath: string }): ReactElement {
  const registry = useFileTabRegistry();
  const file = { rootPath, relativePath: "draft.ts" };
  const fileKey = taskExecutionSelectedFileKey(file);
  const leave = useFileTabsLeaveController({ ownerKey: OWNER_KEY, repoPath: rootPath });
  useFileTabsLeaveGuard(leave);
  const hasUnsavedEdits = useSyncExternalStore(
    registry.subscribe,
    () => registry.read(OWNER_KEY, fileKey)?.leavePolicy === "confirm",
  );
  return (
    <>
      <output data-testid="draft">{hasUnsavedEdits ? file.relativePath : "none"}</output>
      <output data-testid="pending-discard">{String(leave.dialog.open)}</output>
      <button type="button" onClick={() => editFileTab(registry, OWNER_KEY, file)}>
        Edit draft
      </button>
      <button type="button" onClick={() => leave.dialog.onKeepEditing()}>
        Keep editing
      </button>
      <button type="button" onClick={leave.dialog.onDiscard}>
        Discard draft
      </button>
    </>
  );
}
