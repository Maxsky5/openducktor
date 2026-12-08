import {
  ArrowLeft,
  Check,
  CircleAlert,
  Copy,
  Download,
  History,
  Loader2,
  Pencil,
  Redo2,
  RotateCcw,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import type { ReactElement } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { ActionMenu, type MenuCommand } from "@/components/ui/action-menu";
import { TooltipButton } from "../tooltip-button";
import { StatusPill } from "../workflow-status";
import { workflowStatus } from "../workflow-status-text";
import { WORKFLOWS_ROUTE, workflowPath } from "../workflow-routes";
import { EditorPanelToggle } from "./chat/editor-panel-toggles";
import { useEditor, useEditorState, useEditorView } from "./editor-context";
import { EditorHeaderSlot } from "./editor-header-slot";
import { VersionSwitcher } from "./version-switcher";

export type EditorHeaderCommands = {
  /** Null when another place offers Duplicate. */
  readonly duplicate: () => void;
  readonly openVersions: (() => void) | null;
  readonly openExport: (() => void) | null;
  readonly discardDraft: () => void;
  /** The `opener` takes the focus back when the dialog closes. */
  readonly publish: (opener: HTMLElement) => void;
  readonly duplicating: boolean;
};

function SaveStatus(): ReactElement {
  const { store } = useEditor();
  const save = useEditorState((state) => state.save);
  const stopped = useEditorState((state) => state.syncNotice !== null);
  // The sync notice under the header says why the autosave stopped and what to do.
  if (stopped)
    return (
      <span className="flex items-center gap-1 text-xs text-destructive-muted">
        <CircleAlert aria-hidden="true" className="size-3.5 shrink-0" />
        Not saved
      </span>
    );
  if (save.status === "failed")
    return (
      <span className="flex min-w-0 items-center gap-2 text-xs text-destructive-muted" role="alert">
        <CircleAlert aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate" title={save.message}>
          Not saved
        </span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => store.getState().retrySave()}
        >
          <RotateCcw className="size-3.5" />
          Retry
        </Button>
      </span>
    );
  const saving = save.status === "saving";
  return (
    <span
      className="flex w-16 items-center gap-1 text-xs text-muted-foreground @max-[38rem]/editor-header:w-auto"
      title="The editor saves the draft as you edit"
    >
      {saving ? (
        <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
      ) : (
        // A lone check reads as a button, so a narrow header hides it.
        <Check aria-hidden="true" className="size-3.5 @max-[38rem]/editor-header:hidden" />
      )}
      {/* A narrow header keeps only the spinner while it saves. Screen readers still read it. */}
      <span className="@max-[38rem]/editor-header:sr-only">{saving ? "Saving" : "Saved"}</span>
    </span>
  );
}

/** Undo, Redo, and the save status of an editable workflow. */
function HistoryCommands(): ReactElement {
  const { store } = useEditor();
  const canUndo = useEditorState((state) => state.past.length > 0);
  const canRedo = useEditorState((state) => state.future.length > 0);
  return (
    <div className="flex items-center gap-1">
      <SaveStatus />
      <TooltipButton
        type="button"
        size="icon"
        variant="ghost"
        className="size-8"
        label="Undo"
        tooltip="Undo (⌘Z)"
        disabled={!canUndo}
        onClick={() => store.getState().undo()}
      >
        <Undo2 className="size-4" />
      </TooltipButton>
      <TooltipButton
        type="button"
        size="icon"
        variant="ghost"
        className="size-8"
        label="Redo"
        tooltip="Redo (⇧⌘Z)"
        disabled={!canRedo}
        onClick={() => store.getState().redo()}
      >
        <Redo2 className="size-4" />
      </TooltipButton>
    </div>
  );
}

/** Versions, Export, Duplicate, and Discard draft, as the workflow offers them. */
function useMenuCommands(commands: EditorHeaderCommands, builtin: boolean): MenuCommand[] {
  const readOnly = useEditorState((state) => state.readOnly);
  const hasDraft = useEditorState((state) => state.hasDraft);
  const saving = useEditorState((state) => state.save.status === "saving");
  const list: MenuCommand[] = [];
  if (commands.openVersions)
    list.push({ label: "Versions", Icon: History, run: commands.openVersions });
  if (commands.openExport)
    list.push({ label: "Export as YAML", Icon: Download, run: commands.openExport });
  // The built-in workflow offers Duplicate as its main command, in the header.
  if (!builtin)
    list.push({
      label: "Duplicate",
      Icon: Copy,
      run: commands.duplicate,
      disabled: commands.duplicating,
      busy: commands.duplicating,
    });
  if (!readOnly && hasDraft)
    list.push({
      label: "Discard draft",
      Icon: Trash2,
      run: commands.discardDraft,
      disabled: saving,
      destructive: true,
    });
  return list;
}

const publishHintOf = (errorCount: number, saved: boolean): string => {
  if (errorCount > 0) return "Fix the problems first";
  if (!saved) return "Wait until the draft is saved";
  return "Publish the draft as the next version";
};

/** Publish while the workflow has a draft. Without a draft, the status pill says it is live. */
function PublishButton({
  onPublish,
}: {
  onPublish: (opener: HTMLElement) => void;
}): ReactElement | null {
  const errorCount = useEditorView((view) => view.errorCount);
  const hasDraft = useEditorState((state) => state.hasDraft);
  const saved = useEditorState((state) => state.save.status === "saved");
  if (!hasDraft) return null;
  return (
    <TooltipButton
      type="button"
      size="sm"
      // A narrow header shows Publish as an icon, so the name and the status keep their room.
      className="gap-1.5 @max-[38rem]/editor-header:size-8 @max-[38rem]/editor-header:px-0"
      label="Publish"
      tooltip={publishHintOf(errorCount, saved)}
      disabled={!saved || errorCount > 0}
      onClick={(event) => onPublish(event.currentTarget)}
    >
      <Upload className="size-3.5" />
      <span className="@max-[38rem]/editor-header:sr-only">Publish</span>
    </TooltipButton>
  );
}

/** The way back to the workflow list. */
function BackToWorkflows(): ReactElement {
  return (
    <TooltipButton asChild size="icon" variant="ghost" className="size-8" label="Back to Workflows">
      <Link to={WORKFLOWS_ROUTE}>
        <ArrowLeft className="size-4" />
      </Link>
    </TooltipButton>
  );
}

/**
 * The status grows into the room that the name leaves, up to its full width, so the name shrinks
 * only when the status is at its minimum. A narrow header shows the short status label.
 */
const HEADER_STATUS_CLASS = "min-w-11 max-w-max flex-1";

/**
 * One row of the full-width header: the way back, the toggle of the element list, the workflow
 * name, the version menu, the history, and the commands of the workflow. A published version offers the
 * way back to the editable workflow.
 */
export function EditorHeader({
  builtin,
  routeVersion,
  latestVersion,
  libraryHasDraft,
  commands,
  inert,
}: {
  builtin: boolean;
  routeVersion: number | null;
  latestVersion: number | null;
  /** Whether the library lists a draft. A version view has no draft of its own. */
  libraryHasDraft: boolean;
  commands: EditorHeaderCommands;
  /** Whether the header takes no input, such as while the next version loads. */
  inert: boolean;
}): ReactElement {
  const name = useEditorState((state) => state.document.definition.label);
  const workflowId = useEditorState((state) => state.workflowId);
  const readOnly = useEditorState((state) => state.readOnly);
  const hasDraft = useEditorState((state) => state.hasDraft);
  const status = workflowStatus({ builtin, routeVersion, hasDraft, latestVersion });
  const menuCommands = useMenuCommands(commands, builtin);
  return (
    <EditorHeaderSlot inert={inert}>
      <BackToWorkflows />
      {/* The back button leaves the editor, so a rule sets it apart from the panel toggle. */}
      <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border" />
      <EditorPanelToggle panel="left" />
      <h1 className="min-w-0 max-w-[50%] truncate text-sm font-semibold">{name || workflowId}</h1>
      {!builtin && latestVersion !== null ? (
        <VersionSwitcher
          workflowId={workflowId}
          status={status}
          routeVersion={routeVersion}
          latestVersion={latestVersion}
          hasDraft={routeVersion === null ? hasDraft : libraryHasDraft}
          className={HEADER_STATUS_CLASS}
        />
      ) : (
        <StatusPill status={status} className={HEADER_STATUS_CLASS} />
      )}
      <div data-command-group className="ml-auto flex shrink-0 items-center gap-1">
        {readOnly ? null : <HistoryCommands />}
        <ActionMenu label="More commands" commands={menuCommands} />
        {builtin ? (
          <Button
            type="button"
            size="sm"
            className="ml-1 gap-1.5"
            disabled={commands.duplicating}
            onClick={commands.duplicate}
          >
            {commands.duplicating ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Copy className="size-3.5" />
            )}
            Duplicate
          </Button>
        ) : null}
        {routeVersion === null ? null : (
          <Button asChild size="sm" className="ml-1 gap-1.5">
            <Link to={workflowPath(workflowId)}>
              <Pencil className="size-3.5" />
              {libraryHasDraft ? "Open the draft" : "Edit workflow"}
            </Link>
          </Button>
        )}
        {readOnly ? null : (
          <div className="ml-1">
            <PublishButton onPublish={commands.publish} />
          </div>
        )}
      </div>
    </EditorHeaderSlot>
  );
}
