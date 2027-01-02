import { FileDown, FileUp, LoaderCircle, ShieldQuestionMark } from "lucide-react";
import { type ReactElement, useId } from "react";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { WORKSPACE_TILE_ON_CARD } from "@/components/layout/workspace-tile-styles";
import type { RepositoryChangeKind, RepositoryWriteResult } from "./repository-changes";
import {
  isChangedInRepository,
  lockReason,
  type WorkspaceWorkflowState,
} from "./workflow-repository-model";

type ChipTone = "muted" | "info" | "warning" | "review" | "destructive" | "success";

const TONE_CLASS = {
  muted: "border-transparent text-muted-foreground",
  info: "border-info-border bg-info-surface text-info-muted",
  warning: "border-warning-border bg-warning-surface text-warning-muted",
  review: "border-review-border bg-review-surface text-review-muted",
  destructive: "border-destructive-border bg-destructive-surface text-destructive-muted",
  success: "border-success-border bg-success-surface text-success-muted",
} satisfies Record<ChipTone, string>;

/** The status of a workspace: its file, or the result of its last write. */
type Chip = {
  readonly text: string;
  readonly tone: ChipTone;
  /** More detail, as a tooltip. */
  readonly title?: string | undefined;
};

const PENDING_TEXT = {
  save: "Saving…",
  update: "Updating…",
  replace: "Replacing…",
  remove: "Removing…",
} satisfies Record<RepositoryChangeKind, string>;

const DONE_TEXT = {
  save: "Saved",
  update: "Updated",
  replace: "Replaced",
  remove: "Removed",
} satisfies Record<RepositoryChangeKind, string>;

const chipOf = (
  state: WorkspaceWorkflowState,
  result: RepositoryWriteResult | undefined,
  version: number,
): Chip => {
  if (result?.status === "pending") return { text: PENDING_TEXT[result.kind], tone: "muted" };
  if (result?.status === "done") return { text: DONE_TEXT[result.kind], tone: "success" };
  if (result?.status === "failed") return { text: "Failed", tone: "destructive" };
  const { copy } = state;
  switch (copy.kind) {
    case "reading":
      return { text: "Reading…", tone: "muted" };
    case "failed":
      return { text: "Could not read", tone: "destructive", title: lockReason(state) ?? undefined };
    case "absent":
      return { text: "Not in repository", tone: "muted" };
    case "saved":
      if (copy.standing?.kind === "older")
        return {
          text: "Older version",
          tone: "warning",
          title: `The file has version ${copy.standing.version}. Apply replaces it with version ${version} while the box stays checked.`,
        };
      if (copy.standing?.kind === "changed")
        return {
          text: "Changed in repository",
          tone: "review",
          title:
            "The file matches no published version, such as after a teammate edit. Apply keeps it unless you replace it.",
        };
      return { text: "In repository", tone: "info" };
    case "problem":
      return {
        text: copy.file.state === "unreadable" ? "Unreadable file" : "Invalid file",
        tone: "destructive",
        title: `${copy.file.problem.message} ${copy.file.problem.nextAction}`,
      };
  }
};

/** The shield of a repository that new tasks do not read workflows from yet. */
function UntrustedMark(): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label="Not trusted" className="flex shrink-0 text-muted-foreground">
          <ShieldQuestionMark aria-hidden="true" className="size-3.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-64">
        Not trusted. New tasks use the workflows of this repository after you trust it in Repository
        settings.
      </TooltipContent>
    </Tooltip>
  );
}

const ACTION_CLASS = "h-6 gap-1 px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5";

/** A small bordered action of a changed file, with its tooltip. */
function ChangedFileAction({
  label,
  tooltip,
  icon,
  pressed,
  disabled,
  onClick,
}: {
  label: string;
  tooltip: string;
  icon: ReactElement;
  /** Set for a toggle: true while Apply will run it. */
  pressed?: boolean;
  disabled: boolean;
  onClick: () => void;
}): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className={cn(
            ACTION_CLASS,
            pressed &&
              "border-primary bg-primary/10 text-primary-emphasis hover:bg-primary/15 hover:text-primary-emphasis",
          )}
          aria-pressed={pressed}
          disabled={disabled}
          onClick={onClick}
        >
          {icon}
          {label}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-64">
        {tooltip}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The choices of a file that matches no published version, one per direction: "Import" makes the
 * file the draft of the library workflow, and the "Overwrite" toggle makes Apply write the latest
 * published version over the file while the box is checked.
 */
function ChangedFileActions({
  version,
  checked,
  replace,
  disabled,
  onReplaceChange,
  onUseVersion,
}: {
  version: number;
  checked: boolean;
  replace: boolean;
  disabled: boolean;
  onReplaceChange: (replace: boolean) => void;
  onUseVersion: () => void;
}): ReactElement {
  let outcome = "Changed outside your library. Apply leaves it as it is.";
  if (!checked) outcome = "Apply removes it. Its changes are lost.";
  else if (replace)
    outcome = `Apply overwrites it with your version ${version}. Its changes are lost.`;
  return (
    <div className="flex flex-col items-start gap-1 pt-0.5 pl-14">
      <span className="text-xs text-muted-foreground">{outcome}</span>
      <div className="flex items-center gap-1.5">
        <ChangedFileAction
          label="Import"
          tooltip="Your workflow gets the repository version as a draft to review."
          icon={<FileDown aria-hidden="true" />}
          disabled={disabled}
          onClick={onUseVersion}
        />
        {checked ? (
          <ChangedFileAction
            label="Overwrite"
            tooltip={`On Apply, your version ${version} replaces the repository version.`}
            icon={<FileUp aria-hidden="true" />}
            pressed={replace}
            disabled={disabled}
            onClick={() => onReplaceChange(!replace)}
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * One workspace in Save in repositories, on one line: the check box of its wanted state, its tile
 * and name, with the path as a tooltip, a shield when it is not trusted, and its status. A file
 * that matches no published version adds its choices under the line, and a failed write its
 * message.
 */
export function RepositoryChangeRow({
  state,
  version,
  checked,
  replace,
  result,
  disabled,
  onCheckedChange,
  onReplaceChange,
  onUseVersion,
}: {
  state: WorkspaceWorkflowState;
  /** The latest published version, which a checked box asks for. */
  version: number;
  checked: boolean;
  /** Whether Apply writes the latest version over a changed file. */
  replace: boolean;
  result: RepositoryWriteResult | undefined;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
  onReplaceChange: (replace: boolean) => void;
  /** Makes the file of the workspace the draft of the library workflow. */
  onUseVersion: () => void;
}): ReactElement {
  const id = useId();
  const { workspace } = state;
  const locked = lockReason(state);
  const chip = chipOf(state, result, version);
  const failure = result?.status === "failed" ? result.message : null;
  return (
    <li className="flex flex-col rounded-md px-2 py-1.5 hover:bg-accent/60">
      <div className="flex min-w-0 items-center gap-2.5">
        <Checkbox
          id={id}
          aria-describedby={`${id}-status`}
          checked={checked}
          disabled={disabled || locked !== null || result?.status === "pending"}
          onCheckedChange={(next) => onCheckedChange(next === true)}
        />
        <WorkspaceTile workspace={workspace} size="xs" className={WORKSPACE_TILE_ON_CARD} />
        <label
          htmlFor={id}
          title={
            [workspace.checkouts[0]?.checkout?.repoPath, locked]
              .filter((line) => line)
              .join("\n") || undefined
          }
          className="min-w-0 flex-1 truncate text-sm font-medium"
        >
          {workspace.workspaceName}
        </label>
        {state.trusted === false ? <UntrustedMark /> : null}
        <span
          id={`${id}-status`}
          title={chip.title}
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-px text-[11px] font-medium whitespace-nowrap",
            TONE_CLASS[chip.tone],
          )}
        >
          {result?.status === "pending" ? (
            <LoaderCircle aria-hidden="true" className="size-3 animate-spin" />
          ) : null}
          {chip.text}
        </span>
      </div>
      {isChangedInRepository(state) && result?.status !== "pending" && result?.status !== "done" ? (
        <ChangedFileActions
          version={version}
          checked={checked}
          replace={replace}
          disabled={disabled}
          onReplaceChange={onReplaceChange}
          onUseVersion={onUseVersion}
        />
      ) : null}
      {failure ? <p className="pt-0.5 pl-14 text-xs text-destructive-muted">{failure}</p> : null}
    </li>
  );
}
