import {
  formatProblemPath,
  type WorkflowLibraryEntry,
  type WorkflowLibraryState,
  type WorkflowTaskRef,
} from "@openducktor/contracts";
import { builtinSharedState, isCoreState } from "@openducktor/workflows";
import { workflowLibraryQueryOptions } from "@openducktor/frontend-core/queries/workflow-library";
import { useQuery } from "@tanstack/react-query";
import { Columns3, Globe, Upload } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { hasTaskBoard } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { useWorkspaceState } from "@/state";
import { availabilitySummary, availableTo } from "../../library/workflow-availability";
import { ProblemMarker } from "../panels/problem-marker";
import { ProblemMessage } from "../problem-text";
import type { LocatedProblem } from "../model/editor-derivation";
import { TaskMovesDialog } from "./task-moves-dialog";

/** A board column of the draft. */
type DraftState = Pick<WorkflowLibraryState, "id" | "label" | "tone">;

/** The warnings of a draft and the element names of their messages, or why the check failed. */
export type DraftCheck = {
  readonly warnings: readonly LocatedProblem[];
  /** The name of each element by ID, for the warning messages. */
  readonly names: ReadonlyMap<string, string>;
  /** Why the draft could not be checked. The host checks it again on publish. */
  readonly error: string | null;
  /** The check still reads what it needs. The dialog shows its loader until it ends. */
  readonly preparing: boolean;
};

export type PublishRequest = {
  readonly moveTasks: WorkflowTaskRef[];
  /** The selected repository can use the workflow, so new tasks there can pick it at once. */
  readonly usableHere: boolean;
};

/**
 * The board columns that the draft shares with other workflows by state ID. A shared column must
 * look the same in each workflow. The editor already holds the draft to the published look of the
 * others, so a difference here comes from the draft of another workflow, which must then match. The
 * state IDs of the built-in workflow keep their built-in look, so they never differ.
 */
function SharedColumnsNote({
  workflowId,
  states,
  others,
}: {
  workflowId: string;
  states: readonly DraftState[];
  others: readonly WorkflowLibraryEntry[];
}): ReactElement | null {
  const shared = states.flatMap((state) => {
    if (isCoreState(state.id) || builtinSharedState(state.id)) return [];
    const users = others.flatMap(({ id, name, states: columns }) => {
      const column =
        id === workflowId ? undefined : columns.find(({ id: other }) => other === state.id);
      return column ? [{ name, column }] : [];
    });
    const differs = users.find(
      ({ column }) =>
        column.label !== (state.label || state.id) ||
        (column.tone ?? "neutral") !== (state.tone ?? "neutral"),
    );
    return users.length > 0 ? [{ state, users, differs }] : [];
  });
  if (shared.length === 0) return null;
  const columns = shared.map(({ state }) => `“${state.label || state.id}”`).join(", ");
  const workflows = [...new Set(shared.flatMap(({ users }) => users.map(({ name }) => name)))];
  const one = shared.length === 1;
  return (
    <div className="flex flex-col gap-2 text-sm text-muted-foreground">
      <p className="flex items-start gap-2">
        <Columns3 aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>
          {one ? "The column" : "The columns"} {columns} {one ? "is" : "are"} shared with{" "}
          {workflows.join(", ")}. They must look the same in both.
        </span>
      </p>
      {shared.flatMap(({ state, differs }) =>
        differs
          ? [
              <p
                key={state.id}
                className="ml-6 rounded-md border border-warning-border bg-warning-surface px-3 py-2 text-warning-surface-foreground"
              >
                The draft of {differs.name} shows “{state.label || state.id}” another way. It must
                match before {differs.name} can publish.
              </p>,
            ]
          : [],
      )}
    </div>
  );
}

/** The warnings of the draft, each with the marker of the problems panel. */
function WarningList({
  warnings,
  names,
}: {
  warnings: readonly LocatedProblem[];
  names: ReadonlyMap<string, string>;
}): ReactElement {
  return (
    <ul className="flex flex-col gap-1.5 text-sm">
      {warnings.map((warning) => (
        <li
          key={`${warning.target.key}:${formatProblemPath(warning.path)}:${warning.message}`}
          className="flex items-start gap-2"
        >
          <ProblemMarker level="warning" className="mt-0.5 size-4" />
          <span>
            <ProblemMessage message={warning.message} names={names} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Publishes the draft. It shows the open warnings, says where the workflow is available, and lists
 * the tasks on older versions that can move to the new version.
 */
export function PublishDialog({
  open,
  onOpenChange,
  workflowId,
  latestVersion,
  states,
  check,
  fixHint,
  availabilityHint,
  onPublish,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workflowId: string;
  latestVersion: number | null;
  /** The board columns of the draft. */
  states: readonly DraftState[];
  /** The warnings of the draft. Errors stop a publication before the dialog opens. */
  check: DraftCheck;
  /** The end of "You can publish anyway, or …", such as how to fix the draft. */
  fixHint: ReactNode;
  /** Where to change the availability, after the place where the workflow is available. */
  availabilityHint?: string;
  onPublish: (request: PublishRequest) => Promise<void>;
  onCloseAutoFocus?: (event: Event) => void;
}): ReactElement {
  const { activeWorkspace, workspaces } = useWorkspaceState();
  const library = useQuery({ ...workflowLibraryQueryOptions(), enabled: open });
  const entry = library.data?.workflows.find(({ id }) => id === workflowId);
  // A check that failed can hide warnings, so it counts as warnings to check.
  const hasWarnings = check.warnings.length > 0 || check.error !== null;

  return (
    <TaskMovesDialog
      open={open}
      onOpenChange={onOpenChange}
      workflowId={workflowId}
      states={states}
      target="draft"
      title="Publish the draft"
      description={`The draft becomes version ${(latestVersion ?? 0) + 1}. New tasks use it.`}
      movesTitle="Move tasks from older versions"
      showMoves={latestVersion !== null}
      preparing={check.preparing}
      confirmLabel={hasWarnings ? "Publish anyway" : "Publish"}
      ConfirmIcon={Upload}
      onCloseAutoFocus={onCloseAutoFocus}
      onConfirm={(moveTasks) =>
        onPublish({
          moveTasks,
          usableHere:
            entry !== undefined &&
            activeWorkspace !== null &&
            hasTaskBoard(activeWorkspace) &&
            availableTo(entry.availability, activeWorkspace.workspaceId),
        })
      }
    >
      {library.data ? (
        <SharedColumnsNote
          workflowId={workflowId}
          states={states}
          others={library.data.workflows}
        />
      ) : null}
      {hasWarnings ? (
        // The look of the problems panel: a quiet surface with an amber mark on each row.
        <section className="flex flex-col gap-2 rounded-md border border-border bg-muted/40 p-3">
          {check.error ? (
            <p className="text-sm text-destructive-muted">
              The warnings could not load. {check.error}
            </p>
          ) : (
            <>
              <h3 className="text-sm font-medium">{check.warnings.length} to check</h3>
              <WarningList warnings={check.warnings} names={check.names} />
            </>
          )}
          <p className="text-sm text-muted-foreground">You can publish anyway, or {fixHint}.</p>
        </section>
      ) : null}
      {entry ? (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <Globe aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>
            Available in: {availabilitySummary(entry.availability, workspaces)}.
            {availabilityHint ? ` ${availabilityHint}` : null}
          </span>
        </p>
      ) : null}
    </TaskMovesDialog>
  );
}
