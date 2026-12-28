import type { WorkflowLibraryEntry } from "@openducktor/contracts";
import { workflowDocumentQueryOptions } from "@openducktor/frontend-core/queries/workflow-library";
import { useQueryClient } from "@tanstack/react-query";
import {
  Copy,
  Download,
  ExternalLink,
  FolderGit2,
  Globe,
  ListChecks,
  ListX,
  Star,
  Trash2,
  Upload,
  Workflow,
} from "lucide-react";
import { memo, type ReactElement, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { cn } from "@/lib/utils";
import { useWorkspaceState } from "@/state";
import { ActionMenu, type MenuCommand } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { workflowPath } from "../workflow-routes";
import { StatusPill } from "../workflow-status";
import { workflowListStatus } from "../workflow-status-text";
import { StatePipeline } from "./state-pipeline";
import type { RowDialogKind } from "./use-row-dialog";
import { availabilitySummary, availableNowhere } from "./workflow-availability";
import { WORKFLOW_LIST_GRID, WORKFLOW_LIST_ROW } from "./workflow-list-grid";
import { RepositoryOnlyRows } from "./repository/repository-only-rows";
import {
  UNPUBLISHED_REASON,
  WorkflowRepositoriesCell,
} from "./repository/workflow-repository-cells";
import {
  useWorkflowRepositories,
  type WorkflowRepositories,
} from "./repository/workflow-repository-context";
import { filterWorkflowRows } from "./repository/workflow-repository-model";

export type WorkflowRowCommands = {
  /** Opens a row dialog. The `opener` takes the focus back when the dialog closes. */
  readonly openDialog: (
    kind: RowDialogKind,
    entry: WorkflowLibraryEntry,
    opener: HTMLElement | null,
  ) => void;
  readonly duplicate: (entry: WorkflowLibraryEntry) => void;
  readonly setDefault: (entry: WorkflowLibraryEntry) => void;
};

/** Publish as an icon in a narrow table. */
const NARROW_PUBLISH = "@max-[60rem]/workflow-table:size-8 @max-[60rem]/workflow-table:px-0";

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Publish shows while a custom workflow has a draft. Problems in the draft stop it. */
const publishState = (entry: WorkflowLibraryEntry): "hidden" | "blocked" | "ready" => {
  if (entry.source !== "custom" || !entry.draft) return "hidden";
  return entry.draft.problemCount > 0 ? "blocked" : "ready";
};

/** What the draft check says, in the colour of its result. */
const draftReadiness = ({
  problemCount,
  warningCount,
}: NonNullable<WorkflowLibraryEntry["draft"]>) => {
  if (problemCount > 0)
    return {
      text: `${plural(problemCount, "problem")} to fix`,
      className: "text-destructive-muted",
    };
  if (warningCount > 0)
    return { text: `${warningCount} to check`, className: "text-warning-muted" };
  return { text: "Ready to publish", className: "text-muted-foreground" };
};

/** The name of a workflow and its board columns in order. */
const NameCell = memo(function NameCell({
  entry,
  isDefault,
}: {
  entry: WorkflowLibraryEntry;
  isDefault: boolean;
}): ReactElement {
  const builtin = entry.source === "builtin";
  const queryClient = useQueryClient();
  // The pointer or the focus comes before the click, so the document is often there at the open.
  const prefetch = () =>
    void queryClient.prefetchQuery(workflowDocumentQueryOptions(entry.id, null));
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-lg dark:ring-1 dark:ring-border/(--tile-edge) dark:ring-inset",
          builtin
            ? "bg-primary/10 text-primary-emphasis dark:bg-primary/(--tile-tint)"
            : "bg-sky-500/12 text-sky-600 dark:bg-sky-400/(--tile-tint) dark:text-sky-300",
        )}
      >
        <Workflow aria-hidden="true" className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {/* The badges stay on the name line, and the name shortens first. */}
        <div className="flex min-w-0 items-center gap-2">
          <Link
            to={workflowPath(entry.id)}
            title={`${entry.name} (${entry.id})`}
            onPointerEnter={prefetch}
            onFocus={prefetch}
            className="min-w-0 truncate text-sm font-medium after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
          >
            {entry.name}
          </Link>
          {/* A narrow table leaves it out: the Read-only status with its lock says it too. */}
          {builtin ? (
            <span className="shrink-0 rounded-full border border-border px-1.5 text-[11px] text-muted-foreground @max-[60rem]/workflow-table:hidden">
              Built-in
            </span>
          ) : null}
          {isDefault ? (
            <span
              title="New tasks use this workflow unless you pick another one."
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-1.5 text-[11px] font-medium text-primary-emphasis dark:bg-primary/(--tile-tint)"
            >
              <Star aria-hidden="true" className="size-2.5 fill-current" />
              Default
            </span>
          ) : null}
        </div>
        <StatePipeline states={entry.states} />
      </div>
    </div>
  );
});

/** The state of a workflow, and under it the version and the check result of a draft. */
const StatusCell = memo(function StatusCell({
  entry,
}: {
  entry: WorkflowLibraryEntry;
}): ReactElement {
  const { pill, version } = workflowListStatus({
    builtin: entry.source === "builtin",
    hasDraft: entry.draft !== null,
    latestVersion: entry.latestVersion,
  });
  const readiness = entry.draft ? draftReadiness(entry.draft) : null;
  return (
    // The pill and the line under it fit the height of the name and its board columns.
    <div className="flex min-w-0 flex-col items-start gap-0.5">
      <StatusPill status={pill} />
      {version || readiness ? (
        <span className="text-xs leading-3.5 text-muted-foreground">
          {version}
          {version && readiness ? " · " : null}
          {readiness ? <span className={readiness.className}>{readiness.text}</span> : null}
        </span>
      ) : null}
    </div>
  );
});

const AVAILABILITY_ICONS = { all: Globe, only: ListChecks, except: ListX } as const;

/** Which repositories can use the workflow. A click changes it. */
function AvailabilityCell({
  entry,
  commands,
}: {
  entry: WorkflowLibraryEntry;
  commands: WorkflowRowCommands;
}): ReactElement {
  const { workspaces } = useWorkspaceState();
  const summary = availabilitySummary(entry.availability, workspaces);
  const nowhere = availableNowhere(entry.availability, workspaces);
  const Icon = AVAILABILITY_ICONS[entry.availability.mode];
  return (
    // Above the row link, which covers the row so that a click anywhere opens the workflow.
    <button
      type="button"
      aria-label={`Availability of ${entry.name}: ${summary}. Change it`}
      title={summary}
      onClick={(event) => commands.openDialog("availability", entry, event.currentTarget)}
      className={cn(
        "relative flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        nowhere ? "text-warning-muted" : "text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      <span className="truncate">{summary}</span>
    </button>
  );
}

/** The command, turned off with the reason when a reason stops it. */
const blockedBy = (command: MenuCommand, reason: string | null): MenuCommand =>
  reason ? { ...command, disabled: true, reason } : command;

/** The run of a menu command that opens a row dialog. The menu button takes the focus back. */
type OpensDialog = (kind: RowDialogKind) => MenuCommand["run"];

const publishCommands = (entry: WorkflowLibraryEntry, opensDialog: OpensDialog): MenuCommand[] => {
  const state = publishState(entry);
  if (state === "hidden") return [];
  const publish: MenuCommand = { label: "Publish", Icon: Upload, run: opensDialog("publish") };
  return [blockedBy(publish, state === "blocked" ? "Fix the problems first." : null)];
};

/**
 * Make default, for a published workflow. A workflow that some repositories cannot use opens a
 * dialog that also makes it available to all of them.
 */
const makeDefaultCommand = (
  entry: WorkflowLibraryEntry,
  commands: WorkflowRowCommands,
  opensDialog: OpensDialog,
): MenuCommand =>
  blockedBy(
    {
      label: "Make it the default",
      Icon: Star,
      run:
        entry.availability.mode === "all"
          ? () => commands.setDefault(entry)
          : opensDialog("default"),
    },
    entry.source === "custom" && entry.latestVersion === null ? UNPUBLISHED_REASON : null,
  );

/**
 * Save in repositories, Export, and Delete of a custom workflow. Save in repositories and Export
 * need a version. Save in repositories shows only on a host that serves the shared files of a
 * checkout.
 */
const customFileCommands = (
  entry: WorkflowLibraryEntry,
  opensDialog: OpensDialog,
  openRepositories: (() => void) | null,
): MenuCommand[] => {
  if (entry.source !== "custom") return [];
  const unpublished = entry.latestVersion === null ? UNPUBLISHED_REASON : null;
  return [
    ...(openRepositories
      ? [
          blockedBy(
            { label: "Save in repositories…", Icon: FolderGit2, run: openRepositories },
            unpublished,
          ),
        ]
      : []),
    blockedBy({ label: "Export as YAML", Icon: Download, run: opensDialog("export") }, unpublished),
    { label: "Delete", Icon: Trash2, run: opensDialog("delete"), destructive: true },
  ];
};

/**
 * Open, Publish while a custom workflow has a draft, Make default, Duplicate, and for a custom
 * workflow Save in repositories, Export, and Delete.
 */
function useRowCommands(
  entry: WorkflowLibraryEntry,
  isDefault: boolean,
  duplicating: boolean,
  commands: WorkflowRowCommands,
  openRepositories: (() => void) | null,
): MenuCommand[] {
  const navigate = useNavigate();
  const opensDialog: OpensDialog = (kind) => (menuButton) =>
    commands.openDialog(kind, entry, menuButton);
  return [
    {
      label: entry.source === "custom" ? "Open in the editor" : "View",
      Icon: ExternalLink,
      run: () => navigate(workflowPath(entry.id)),
    },
    ...publishCommands(entry, opensDialog),
    { label: "Change availability", Icon: Globe, run: opensDialog("availability") },
    ...(isDefault ? [] : [makeDefaultCommand(entry, commands, opensDialog)]),
    {
      label: "Duplicate",
      Icon: Copy,
      run: () => commands.duplicate(entry),
      disabled: duplicating,
      busy: duplicating,
    },
    ...customFileCommands(entry, opensDialog, openRepositories),
  ];
}

function WorkflowRow({
  entry,
  isDefault,
  duplicating,
  commands,
}: {
  entry: WorkflowLibraryEntry;
  isDefault: boolean;
  duplicating: boolean;
  commands: WorkflowRowCommands;
}): ReactElement {
  const repositories = useWorkflowRepositories();
  const [repositoriesOpen, setRepositoriesOpen] = useState(false);
  const menu = useRowCommands(
    entry,
    isDefault,
    duplicating,
    commands,
    repositories ? () => setRepositoriesOpen(true) : null,
  );
  const availability = <AvailabilityCell entry={entry} commands={commands} />;
  return (
    <li
      data-command-group
      className={cn(
        repositories ? WORKFLOW_LIST_GRID.repository : WORKFLOW_LIST_GRID.plain,
        WORKFLOW_LIST_ROW,
      )}
    >
      <NameCell entry={entry} isDefault={isDefault} />
      <StatusCell entry={entry} />
      {repositories ? availability : null}
      {/* The last cell before the actions shares their two columns, so it uses the room that no
          Publish button takes. The padding of the availability button adds to the gap. */}
      <div className="col-span-2 flex min-w-0 items-center gap-2 @min-[60rem]/workflow-table:gap-6">
        {repositories ? (
          // Above the row link, which covers the row so that a click anywhere opens the workflow.
          <div className="relative flex min-w-0">
            <WorkflowRepositoriesCell
              entry={entry}
              open={repositoriesOpen}
              onOpenChange={setRepositoriesOpen}
            />
          </div>
        ) : (
          availability
        )}
        {/* Above the row link, which covers the row so that a click anywhere opens the workflow. */}
        <div className="relative ml-auto flex shrink-0 items-center gap-1">
          {publishState(entry) === "ready" ? (
            <Button
              type="button"
              size="sm"
              aria-label={`Publish ${entry.name}`}
              title="Publish"
              className={cn("gap-1.5", NARROW_PUBLISH)}
              onClick={(event) => commands.openDialog("publish", entry, event.currentTarget)}
            >
              <Upload aria-hidden="true" className="size-3.5" />
              <span className="@max-[60rem]/workflow-table:sr-only">Publish</span>
            </Button>
          ) : null}
          <ActionMenu label={`Actions for ${entry.name}`} commands={menu} />
        </div>
      </div>
    </li>
  );
}

/** A line in place of the rows, while the filtered workspace reads or when it has no workflow. */
function FilterStateRow({
  repositories,
  workspaceId,
}: {
  repositories: WorkflowRepositories;
  workspaceId: string;
}): ReactElement | null {
  const repository = repositories.repositories.find(
    ({ workspace }) => workspace.workspaceId === workspaceId,
  );
  if (!repository || repository.read.status === "error") return null;
  const name = repository.workspace.workspaceName;
  return (
    <li className="px-4 py-6 text-center text-sm text-muted-foreground">
      {repository.read.status === "pending"
        ? `Reading the workflow files of ${name}…`
        : `The repository of ${name} has no workflow file. Select All workspaces to save a workflow in it.`}
    </li>
  );
}

/**
 * The built-in workflow first, then the custom workflows by name, then the workflow files without
 * a library workflow, with a column header. A workspace filter keeps the workflows that its
 * repository has.
 */
export function WorkflowList({
  entries,
  workspaceId,
  defaultWorkflowId,
  duplicatingId,
  commands,
}: {
  entries: readonly WorkflowLibraryEntry[];
  /** The workspace of the filter. Null shows every workspace. */
  workspaceId: string | null;
  /** The workflow of a new task. */
  defaultWorkflowId: string;
  /** The workflow that is being duplicated now. */
  duplicatingId: string | null;
  commands: WorkflowRowCommands;
}): ReactElement {
  const ordered = useMemo(
    () => [
      ...entries.filter(({ source }) => source === "builtin"),
      ...entries
        .filter(({ source }) => source === "custom")
        .sort((left, right) => left.name.localeCompare(right.name)),
    ],
    [entries],
  );
  const repositories = useWorkflowRepositories();
  const rows = repositories
    ? filterWorkflowRows({ entries: ordered, model: repositories, workspaceId })
    : { entries: ordered, repositoryOnly: [] };
  const empty = rows.entries.length === 0 && rows.repositoryOnly.length === 0;
  return (
    <div className="@container/workflow-table overflow-hidden rounded-lg border border-border bg-card">
      <div
        aria-hidden="true"
        className={cn(
          repositories ? WORKFLOW_LIST_GRID.repository : WORKFLOW_LIST_GRID.plain,
          "border-b border-border bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground",
        )}
      >
        <span>Workflow</span>
        <span>Status</span>
        <span>Available in</span>
        {repositories ? <span>Repositories</span> : null}
        <span />
      </div>
      <ul className="divide-y divide-border">
        {rows.entries.map((entry) => (
          <WorkflowRow
            key={entry.id}
            entry={entry}
            isDefault={entry.id === defaultWorkflowId}
            duplicating={duplicatingId === entry.id}
            commands={commands}
          />
        ))}
        <RepositoryOnlyRows workflows={rows.repositoryOnly} />
        {repositories && workspaceId !== null && empty ? (
          <FilterStateRow repositories={repositories} workspaceId={workspaceId} />
        ) : null}
      </ul>
    </div>
  );
}
