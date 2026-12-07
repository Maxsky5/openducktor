import type { WorkflowLibraryEntry } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  workflowDocumentQueryOptions,
  workflowLibraryQueryOptions,
} from "@openducktor/frontend-core/queries/workflow-library";
import { workflowCatalogQueryOptions } from "@openducktor/frontend-core/queries/workflows";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useMemo } from "react";
import { Link, useNavigate } from "react-router";
import {
  type DraftCheck,
  type PublishRequest,
  PublishDialog,
} from "../editor/dialogs/publish-dialog";
import { checkDraft, editorCheckContext, editorLibraryOf } from "../editor/model/editor-derivation";
import { toastPublishProblems, usePublishedToast } from "../use-published-toast";
import { usePublishWorkflow } from "../use-workflow-library-commands";
import { workflowPath } from "../workflow-routes";
import type { RowDialogProps } from "./use-row-dialog";

type DraftResult = Omit<DraftCheck, "preparing">;

const NO_RESULT: DraftResult = { warnings: [], names: new Map(), error: null };

/**
 * The warnings of the saved draft, checked as the editor checks it: with the catalog roles and the
 * other workflows of the library.
 */
const useDraftWarnings = (entry: WorkflowLibraryEntry, enabled: boolean): DraftCheck => {
  const documentRead = useQuery({ ...workflowDocumentQueryOptions(entry.id, null), enabled });
  const catalogRead = useQuery({ ...workflowCatalogQueryOptions(), enabled });
  const libraryRead = useQuery({ ...workflowLibraryQueryOptions(), enabled });
  const published = entry.latestVersion !== null;
  const result = useMemo((): DraftResult => {
    if (!documentRead.data || !catalogRead.data || !libraryRead.data) return NO_RESULT;
    try {
      const context = editorCheckContext(
        catalogRead.data,
        editorLibraryOf(libraryRead.data),
        entry.id,
        { published, readOnly: false },
      );
      const { problems, elementNames } = checkDraft(documentRead.data.document, context);
      const warnings = problems.filter(({ severity }) => severity === "warning");
      return { warnings, names: elementNames, error: null };
    } catch (cause) {
      return { ...NO_RESULT, error: errorMessage(cause) };
    }
  }, [documentRead.data, catalogRead.data, libraryRead.data, entry.id, published]);
  const readError = documentRead.error ?? catalogRead.error ?? libraryRead.error;
  return {
    preparing: documentRead.isPending || catalogRead.isPending || libraryRead.isPending,
    ...result,
    error: readError ? errorMessage(readError) : result.error,
  };
};

/**
 * Publishes the saved draft of a workflow from the workflow list, with the warnings that the
 * editor would show. The row shows where the workflow is available, so the dialog gives no hint to
 * change it.
 */
export function PublishDraftDialog({
  entry,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: RowDialogProps): ReactElement {
  const navigate = useNavigate();
  const publishWorkflow = usePublishWorkflow();
  const toastPublished = usePublishedToast();
  const editorPath = workflowPath(entry.id);
  // A publication reads the library again, and the dialog closes after it, so it reads nothing then.
  const check = useDraftWarnings(entry, open && !publishWorkflow.isPending);

  const publish = async ({ moveTasks, usableHere }: PublishRequest) => {
    const result = await publishWorkflow.mutateAsync({ workflowId: entry.id, moveTasks });
    onOpenChange(false);
    if (result.outcome === "problems") toastPublishProblems(() => navigate(editorPath));
    else toastPublished(entry.id, result.version, usableHere);
  };

  return (
    <PublishDialog
      open={open}
      onOpenChange={onOpenChange}
      workflowId={entry.id}
      latestVersion={entry.latestVersion}
      states={entry.states}
      check={check}
      fixHint={
        <>
          <Link
            to={editorPath}
            className="rounded-sm font-medium text-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            open the workflow
          </Link>{" "}
          first
        </>
      }
      onPublish={publish}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  );
}
