import type { ComponentProps, ReactElement } from "react";
import { useEditorState, useEditorView } from "../editor-context";
import { type DraftCheck, PublishDialog } from "./publish-dialog";

/** The publish dialog with the columns and the warnings of the open draft. */
export function EditorPublishDialog(
  props: Pick<
    ComponentProps<typeof PublishDialog>,
    "open" | "onOpenChange" | "workflowId" | "latestVersion" | "onPublish" | "onCloseAutoFocus"
  >,
): ReactElement {
  const states = useEditorState((state) => state.document.definition.states);
  const problems = useEditorView((view) => view.problems);
  const names = useEditorView((view) => view.elementNames);
  const check: DraftCheck = {
    warnings: problems.filter(({ severity }) => severity === "warning"),
    names,
    error: null,
    preparing: false,
  };
  return (
    <PublishDialog
      {...props}
      states={states}
      check={check}
      fixHint="close this and fix the draft first"
      availabilityHint="You can change it on the Workflows page."
    />
  );
}
