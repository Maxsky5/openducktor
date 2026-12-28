import { sharedWorkflowFilePath, type WorkflowLibraryEntry } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  useSharedRepoSettingsReviews,
  useWorkflowRepositoryWrites,
} from "@openducktor/frontend-core/queries/shared-repo-files";
import { LoaderCircle } from "lucide-react";
import { type KeyboardEvent, type ReactElement, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ToolbarSearchField } from "@/components/ui/search-field";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RepositoryChangeRow } from "./repository-change-row";
import { RepositoryChangesConfirm } from "./repository-workflow-confirm";
import type { WorkflowRepositories } from "./workflow-repository-context";
import {
  changeSummary,
  countChanges,
  EMPTY_SELECTION,
  isChecked,
  isReplaced,
  needsConfirmation,
  pendingChanges,
  type RepositoryChange,
  type RepositorySelection,
  type RepositoryWriteResult,
  toggleReplace,
  toggleRepository,
  withResults,
} from "./repository-changes";
import {
  filterRepositoryStates,
  removeInput,
  saveInput,
  scopeOf,
  sortRepositoryStates,
  type WorkspaceWorkflowState,
  checkoutKey,
} from "./workflow-repository-model";

/** Arrow Up and Arrow Down move the focus between the search field and the check boxes. */
const moveFocus = (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const targets = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("input, [role=checkbox]:not(:disabled)"),
  ];
  const index = targets.findIndex((target) => target === event.target);
  if (index === -1) return;
  const next = targets[event.key === "ArrowDown" ? index + 1 : index - 1];
  if (!next) return;
  event.preventDefault();
  next.focus();
};

/**
 * The repositories of a workflow, for the popover of its Repositories cell. Each check box sets
 * whether a repository has the latest published version: it starts checked where the repository
 * has the file. A file that matches no published version stays as it is, unless the user replaces
 * it or uses it as the library draft. Apply writes every change in parallel, after a confirmation
 * when it removes or replaces a file, and each row shows its own result.
 */
export function SaveInRepositories({
  entry,
  version,
  states,
  repositories,
  onApplied,
  onUseVersion,
}: {
  entry: WorkflowLibraryEntry;
  /** The latest published version, which a save writes. */
  version: number;
  states: readonly WorkspaceWorkflowState[];
  repositories: WorkflowRepositories;
  /** Runs when every change of an Apply succeeds. A failed change keeps the list open. */
  onApplied: () => void;
  /** Makes the file of a workspace the draft of the workflow. */
  onUseVersion: (state: WorkspaceWorkflowState) => void;
}): ReactElement {
  const searchId = useId();
  const writes = useWorkflowRepositoryWrites();
  // The popover mounts this list when it opens. The reviews have a zero stale time, so this
  // observer reads them again, and Apply works on the files as they are now on disk.
  useSharedRepoSettingsReviews(
    states.flatMap(({ workspace, copy }) =>
      copy.kind === "failed" || copy.kind === "reading" ? [] : [scopeOf(workspace)],
    ),
  );
  const [selection, setSelection] = useState<RepositorySelection>(EMPTY_SELECTION);
  const [query, setQuery] = useState("");
  // The changes that the confirmation lists. It keeps them while it closes.
  const [review, setReview] = useState<{
    readonly open: boolean;
    readonly changes: readonly RepositoryChange[];
  }>({ open: false, changes: [] });
  // The order at the last Apply, so the rows stay in place while their writes change them.
  const [keptOrder, setKeptOrder] = useState<readonly string[]>([]);
  const search = useRef<HTMLInputElement | null>(null);
  const sorted = sortRepositoryStates(states, keptOrder);
  const shown = filterRepositoryStates(sorted, query);
  const changes = pendingChanges(sorted, selection);
  const counts = countChanges(changes);
  const writing = [...selection.results.values()].some(({ status }) => status === "pending");

  const write = (change: RepositoryChange): Promise<RepositoryWriteResult> => {
    const { kind, state } = change;
    const run =
      change.kind === "remove"
        ? writes.remove(removeInput(state, change.file))
        : writes.save(saveInput(entry.id, version, state));
    return run.then(
      (): RepositoryWriteResult => ({ status: "done", kind }),
      (cause: unknown): RepositoryWriteResult => ({
        status: "failed",
        kind,
        message: errorMessage(cause),
      }),
    );
  };

  const apply = (targets: readonly RepositoryChange[]) => {
    setKeptOrder(sorted.map(({ workspace }) => checkoutKey(workspace)));
    setSelection((current) =>
      withResults(
        current,
        targets.map(({ kind, state }) => [
          checkoutKey(state.workspace),
          { status: "pending", kind },
        ]),
      ),
    );
    const writesDone = targets.map((change) =>
      write(change).then((result) => {
        setSelection((current) =>
          withResults(current, [[checkoutKey(change.state.workspace), result]]),
        );
        return result;
      }),
    );
    void Promise.all(writesDone).then((results) => {
      if (results.every(({ status }) => status === "done")) onApplied();
    });
  };

  return (
    <TooltipProvider>
      {/* The popover hides while the confirmation shows, because popovers show above dialogs. */}
      <div
        className="flex flex-col"
        data-confirming={review.open || undefined}
        onKeyDown={moveFocus}
      >
        <div className="flex flex-col gap-0.5 px-3 pt-2.5 pb-2">
          <h2 className="text-sm font-semibold">Save in repositories</h2>
          <p className="text-xs text-muted-foreground">
            Checked repositories get version {version} of {entry.name}. Apply removes the file from
            the others. Commit and push the files to share them.
          </p>
        </div>
        <div className="px-3 pb-2">
          <ToolbarSearchField
            ref={search}
            id={searchId}
            label="Search repositories"
            placeholder="Search repositories"
            value={query}
            onValueChange={setQuery}
          />
        </div>
        <ScrollArea className="[&>[data-slot=scroll-area-viewport]]:max-h-72">
          {shown.length === 0 ? (
            <p className="px-3 py-4 text-center text-xs text-muted-foreground">
              No repository matches “{query.trim()}”.
            </p>
          ) : (
            <ul aria-label="Repositories" className="flex flex-col px-1">
              {shown.map((state) => {
                const workspaceId = checkoutKey(state.workspace);
                return (
                  <RepositoryChangeRow
                    key={workspaceId}
                    state={state}
                    version={version}
                    checked={isChecked(selection, state)}
                    replace={isReplaced(selection, state)}
                    result={selection.results.get(workspaceId)}
                    disabled={writing}
                    onCheckedChange={(on) =>
                      setSelection((current) => toggleRepository(current, workspaceId, on))
                    }
                    onReplaceChange={(on) =>
                      setSelection((current) => toggleReplace(current, workspaceId, on))
                    }
                    onUseVersion={() => onUseVersion(state)}
                  />
                );
              })}
            </ul>
          )}
        </ScrollArea>
        {repositories.compareError ? (
          <p className="px-3 pt-2 text-xs text-destructive-muted">
            OpenDucktor could not read the published versions, so older and changed files do not
            show. {repositories.compareError}
          </p>
        ) : null}
        <div className="mt-1 flex items-center justify-between gap-3 border-t border-border px-3 py-2.5">
          <span
            aria-live="polite"
            className="min-w-0 truncate text-xs whitespace-nowrap text-muted-foreground"
          >
            {changeSummary(counts)}
          </span>
          <Button
            type="button"
            size="sm"
            className="shrink-0 gap-1.5"
            disabled={changes.length === 0 || writing}
            onClick={() =>
              needsConfirmation(changes) ? setReview({ open: true, changes }) : apply(changes)
            }
          >
            {writing ? <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" /> : null}
            Apply
          </Button>
        </div>
        <RepositoryChangesConfirm
          open={review.open}
          workflowName={entry.name}
          version={version}
          path={sharedWorkflowFilePath(entry.id)}
          changes={review.changes}
          onOpenChange={(open) => setReview((current) => ({ ...current, open }))}
          onCloseAutoFocus={(event) => {
            // Apply is off while the writes run, so the search field takes the focus back.
            event.preventDefault();
            search.current?.focus();
          }}
          onConfirm={() => {
            setReview((current) => ({ ...current, open: false }));
            apply(review.changes);
          }}
        />
      </div>
    </TooltipProvider>
  );
}
