import type { WorkflowLibraryEntry } from "@openducktor/contracts";
import { ChevronDown, CircleArrowUp, FilePen, FolderGit2, TriangleAlert } from "lucide-react";
import type { ReactElement } from "react";
import { useSettingsModal } from "@/components/features/settings/settings-modal";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { TooltipButton } from "../../tooltip-button";
import { WORKSPACE_TILE_ON_CARD } from "../workflow-list-grid";
import { SaveInRepositories } from "./save-in-repositories";
import { useWorkflowRepositories } from "./workflow-repository-context";
import {
  type RepositoriesSummary,
  summarizeRepositories,
  checkoutKey,
} from "./workflow-repository-model";

/** Why a workflow without a published version cannot go to a repository. */
export const UNPUBLISHED_REASON = "Publish a version first.";

/** The most workspace tiles that a cell shows before "+N". */
const SHOWN_TILES = 3;

const repositoriesText = (count: number) =>
  `${count} ${count === 1 ? "repository" : "repositories"}`;

/** The marks of the cell, as text: older, changed, and invalid files. */
const markTexts = ({ olderCount, changedCount, problemCount }: RepositoriesSummary): string[] => [
  ...(olderCount > 0 ? [`older version in ${repositoriesText(olderCount)}`] : []),
  ...(changedCount > 0 ? [`changed in ${repositoriesText(changedCount)}`] : []),
  ...(problemCount > 0 ? [`invalid file in ${repositoriesText(problemCount)}`] : []),
];

/** What the cell says to a screen reader. */
const cellLabel = (name: string, summary: RepositoriesSummary, published: boolean): string => {
  const { workspaces } = summary;
  const parts = [
    workspaces.length === 0
      ? "not in a repository"
      : `in ${workspaces.map(({ workspaceName }) => workspaceName).join(", ")}`,
    ...markTexts(summary),
  ];
  const action = published ? "Change them" : "Publish a version first to change them";
  return `Repositories of ${name}: ${parts.join("; ")}. ${action}`;
};

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const SAVE_BUTTON_CLASS =
  "h-6 shrink-0 gap-1 px-1.5 font-medium [&_svg:not([class*='size-'])]:size-3.5";

const saveLabelOf = (name: string) => `Save ${name} in repository`;

function SaveButtonContent(): ReactElement {
  return (
    <>
      <FolderGit2 aria-hidden="true" />
      Save in repository
    </>
  );
}

/**
 * The workspace tiles of the repositories that have the file, one mark each for an older, a
 * changed, and an invalid file, and a chevron, as the trigger of Save in repositories. The tooltip
 * names each mark.
 */
function RepositoryTilesTrigger({
  name,
  summary,
  published,
}: {
  name: string;
  summary: RepositoriesSummary;
  published: boolean;
}): ReactElement {
  const { workspaces, olderCount, changedCount, problemCount } = summary;
  const hidden = workspaces.length - SHOWN_TILES;
  const marks = markTexts(summary);
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={cellLabel(name, summary, published)}
              className="flex h-7 min-w-0 items-center gap-1 justify-self-start rounded-md px-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-foreground"
            >
              {workspaces.slice(0, SHOWN_TILES).map((workspace) => (
                <WorkspaceTile
                  key={checkoutKey(workspace)}
                  workspace={workspace}
                  size="xs"
                  className={WORKSPACE_TILE_ON_CARD}
                />
              ))}
              {hidden > 0 ? (
                <span className="pl-0.5 text-xs font-medium tabular-nums">+{hidden}</span>
              ) : null}
              {olderCount > 0 ? (
                <CircleArrowUp
                  aria-hidden="true"
                  className="ml-0.5 size-3.5 shrink-0 text-warning-muted"
                />
              ) : null}
              {changedCount > 0 ? (
                <FilePen
                  aria-hidden="true"
                  className="ml-0.5 size-3.5 shrink-0 text-review-muted"
                />
              ) : null}
              {problemCount > 0 ? (
                <TriangleAlert
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-destructive-muted"
                />
              ) : null}
              <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" className="flex flex-col gap-0.5">
          <span>{published ? "Save in repositories" : UNPUBLISHED_REASON}</span>
          {marks.map((mark) => (
            <span key={mark} className="opacity-80">
              {capitalized(mark)}
            </span>
          ))}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** The trigger of Save in repositories: a skeleton while the files read, a button, or the tiles. */
function RepositoriesTrigger({
  name,
  summary,
  published,
}: {
  name: string;
  summary: RepositoriesSummary;
  published: boolean;
}): ReactElement {
  if (summary.workspaces.length > 0)
    return <RepositoryTilesTrigger name={name} summary={summary} published={published} />;
  if (summary.reading)
    return <Skeleton aria-label="Reading the repositories" className="h-5 w-20" />;
  return (
    <PopoverTrigger asChild>
      <Button
        type="button"
        variant="outline"
        size="xs"
        aria-label={saveLabelOf(name)}
        className={SAVE_BUTTON_CLASS}
      >
        <SaveButtonContent />
      </Button>
    </PopoverTrigger>
  );
}

/**
 * The repositories of a workflow without a published version, such as a workflow just added to the
 * library from a repository file: the repositories that have its file. A save writes a published
 * version, so the list says to publish one first.
 */
function UnpublishedRepositories({
  name,
  summary,
}: {
  name: string;
  summary: RepositoriesSummary;
}): ReactElement {
  return (
    <div className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm font-semibold">Save in repositories</h2>
        <p className="text-xs text-muted-foreground">
          {name} has no published version. Publish a version to save it in repositories or to remove
          it from them.
        </p>
      </div>
      <ul aria-label="Repositories with the file" className="flex flex-col gap-1">
        {summary.workspaces.map((workspace) => (
          <li key={checkoutKey(workspace)} className="flex min-w-0 items-center gap-2 text-sm">
            <WorkspaceTile workspace={workspace} size="xs" className={WORKSPACE_TILE_ON_CARD} />
            <span className="truncate">{workspace.workspaceName}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The repositories of a custom workflow. Without a file in a repository, a button saves it in one.
 * With files, the workspace tiles and a chevron. Both open Save in repositories. A workflow
 * without a published version shows its tiles too, and its list says to publish a version first.
 * Without a file, it shows the button off, with the reason in a tooltip. A built-in workflow shows
 * nothing. The row keeps the open state, so its menu can open Save in repositories too.
 */
export function WorkflowRepositoriesCell({
  entry,
  open,
  onOpenChange,
}: {
  entry: WorkflowLibraryEntry;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement | null {
  const repositories = useWorkflowRepositories();
  if (!repositories || entry.source !== "custom") return null;
  const states = repositories.statesOf(entry.id);
  const summary = summarizeRepositories(states);
  const version = entry.latestVersion;
  if (version === null && summary.workspaces.length === 0 && !summary.reading)
    return (
      <TooltipProvider>
        <TooltipButton
          label={saveLabelOf(entry.name)}
          tooltip={UNPUBLISHED_REASON}
          disabled
          variant="outline"
          size="xs"
          className={SAVE_BUTTON_CLASS}
        >
          <SaveButtonContent />
        </TooltipButton>
      </TooltipProvider>
    );
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {/* One anchor for every state, so the trigger keeps its element when the reading ends. */}
      <PopoverAnchor className="flex min-w-0">
        <RepositoriesTrigger name={entry.name} summary={summary} published={version !== null} />
      </PopoverAnchor>
      <PopoverContent align="end" className="w-96 p-0 has-[[data-confirming]]:invisible">
        {version === null ? (
          <UnpublishedRepositories name={entry.name} summary={summary} />
        ) : (
          <SaveInRepositories
            entry={entry}
            version={version}
            states={states}
            repositories={repositories}
            onApplied={() => onOpenChange(false)}
            onUseVersion={({ workspace, copy }) => {
              if (copy.kind !== "saved") return;
              onOpenChange(false);
              repositories.importFile({
                mode: "use",
                workspace,
                file: copy.file,
                name: entry.name,
                workflowId: entry.id,
              });
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

/** The problem of a workflow file that tasks cannot use, as a line under its row. */
export function WorkflowFileProblem({
  problem,
}: {
  problem: { readonly message: string; readonly nextAction: string };
}): ReactElement {
  return (
    <p className="col-span-full text-xs text-destructive-muted">
      {problem.message} {problem.nextAction}
    </p>
  );
}

/**
 * The notices above the list: the workspaces whose files could not be read, and, under a filter, a
 * quiet notice when the workspace has workflow files that new tasks cannot use until the user
 * trusts its repository.
 */
export function RepositoryWorkflowsNotices({
  workspaceId,
}: {
  /** The workspace of the filter. Null for every workspace. */
  workspaceId: string | null;
}): ReactElement | null {
  const repositories = useWorkflowRepositories();
  const { openSettings } = useSettingsModal();
  if (!repositories) return null;
  const shown = repositories.repositories.filter(
    ({ workspace }) => workspaceId === null || workspace.workspaceId === workspaceId,
  );
  const failed = shown.flatMap(({ workspace, read }) =>
    read.status === "error" ? [{ workspace, message: read.message }] : [],
  );
  const untrusted =
    workspaceId === null
      ? []
      : shown.flatMap(({ workspace, read }) =>
          read.status === "ready" &&
          (read.review.trust === "untrusted" || read.review.trust === "declined") &&
          read.review.workflows.length
            ? [workspace]
            : [],
        );
  return (
    <>
      {failed.length > 0 ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-1 flex-wrap items-center justify-between gap-2">
            <span className="flex flex-col gap-0.5">
              {failed.map(({ workspace, message }) => (
                <span key={checkoutKey(workspace)}>
                  OpenDucktor could not read the workflow files of {workspace.workspaceName}.{" "}
                  {message}
                </span>
              ))}
            </span>
            <Button type="button" size="sm" variant="outline" onClick={repositories.retryFailed}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {untrusted.map((workspace) => (
        <Alert key={checkoutKey(workspace)} role="note">
          <FolderGit2 aria-hidden="true" />
          <AlertDescription className="flex flex-1 flex-wrap items-center justify-between gap-2">
            <span>
              The repository of {workspace.workspaceName} has shared workflows. Trust it in
              Repository settings to use them for new tasks.
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                openSettings({
                  deepLink: {
                    kind: "repository-configuration",
                    workspaceId: workspace.workspaceId,
                  },
                })
              }
            >
              Open Repository settings
            </Button>
          </AlertDescription>
        </Alert>
      ))}
    </>
  );
}
