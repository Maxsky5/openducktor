import { CircleAlert, RefreshCw, TriangleAlert } from "lucide-react";
import { type ReactElement, useState } from "react";
import { Link } from "react-router";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WORKFLOWS_ROUTE } from "../workflow-routes";
import { useEditor, useEditorState } from "./editor-context";

const NOTICE_CLASS = "shrink-0 items-center rounded-none border-x-0 border-t-0 px-4 py-2.5";

/**
 * Why the autosave stopped: the host has a newer draft than the unsaved local edits, or the
 * workflow is no longer at its ID. A conflict offers to reload the host draft or to keep the
 * local edits.
 */
export function EditorSyncNotice({
  onReloadLatest,
}: {
  /** Loads the host document in place. It shows its own failure. */
  onReloadLatest: () => Promise<void>;
}): ReactElement | null {
  const { store } = useEditor();
  const notice = useEditorState((state) => state.syncNotice);
  const [reloading, setReloading] = useState(false);
  if (notice === null) return null;
  if (notice.kind === "missing")
    return (
      <Alert variant="destructive" className={NOTICE_CLASS}>
        <CircleAlert aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <AlertTitle>This workflow is no longer at this ID</AlertTitle>
          <AlertDescription>
            It was deleted, or it got a new ID before its first publication. Edits here do not save.
          </AlertDescription>
        </div>
        <Button asChild size="sm" variant="outline">
          <Link to={WORKFLOWS_ROUTE}>Back to Workflows</Link>
        </Button>
      </Alert>
    );
  const reload = () => {
    setReloading(true);
    onReloadLatest().finally(() => setReloading(false));
  };
  return (
    <Alert variant="warning" className={NOTICE_CLASS}>
      <TriangleAlert aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <AlertTitle>A newer draft is on the host</AlertTitle>
        <AlertDescription>
          Another editor or an agent changed this workflow. Your last edits did not save.
        </AlertDescription>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={reloading} onClick={reload}>
          <RefreshCw className={reloading ? "size-3.5 animate-spin" : "size-3.5"} />
          Reload latest draft
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={reloading}
          onClick={() => store.getState().keepLocalEdits()}
        >
          Keep my edits
        </Button>
      </div>
    </Alert>
  );
}
