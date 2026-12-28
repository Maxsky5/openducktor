import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import {
  isSharedCommandSetting,
  SHARED_SCALAR_SETTING_NAMES,
  sharedFileEntries,
  type RepoSharedSettingsReview,
  type SharedCommand,
  type SharedSettingTarget,
  type SharedSettingValue,
  type SharedWorkflowFileReview,
} from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useSetSharedRepoTrust } from "@openducktor/frontend-core/queries/shared-repo-files";
import { Eye, FolderGit2, Loader2, RefreshCw, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { checkoutReviewProblems } from "@openducktor/frontend-core/queries/checkout-review";
import { ConfirmHeader } from "@/components/features/confirm/confirm-parts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { focusDialogContent } from "@/lib/focus-dialog-content";
import {
  type SharedSettingNames,
  sharedSettingLabel,
  sharedValueText,
} from "./shared-setting-text";

type SharedSettingRow = {
  readonly target: SharedSettingTarget;
  readonly value: SharedSettingValue;
};

/**
 * The settings of the reviewed file with their values, in the order of the file fields. The
 * commands show in their own card.
 */
const sharedSettingRows = (review: RepoSharedSettingsReview): SharedSettingRow[] => {
  if (review.settings.state !== "valid") return [];
  const file = review.settings.values;
  const rows: SharedSettingRow[] = [];
  for (const name of SHARED_SCALAR_SETTING_NAMES) {
    const value = file[name];
    if (value !== undefined && !isSharedCommandSetting(name))
      rows.push({ target: { name }, value });
  }
  for (const { name, entry, value } of sharedFileEntries(review.workspaceId, file).entries)
    if (!isSharedCommandSetting(name)) rows.push({ target: { name, entry }, value });
  return rows;
};

/** The path of a file relative to the checkout. */
const checkoutPath = (repoPath: string, path: string) =>
  path.startsWith(`${repoPath}/`) ? path.slice(repoPath.length + 1) : path;

function ReviewCard({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  /** One line under the items. */
  footer?: string;
}): ReactElement {
  return (
    // A card keeps its height in the scrolling body. Its rounded edge clips its rows.
    <section
      aria-label={title}
      className="shrink-0 overflow-hidden rounded-lg border border-border bg-card"
    >
      <h3 className="border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
        {title}
      </h3>
      {children}
      {footer ? (
        <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">{footer}</p>
      ) : null}
    </section>
  );
}

function SettingsCard({
  rows,
  names,
}: {
  rows: readonly SharedSettingRow[];
  names: SharedSettingNames;
}): ReactElement | null {
  if (rows.length === 0) return null;
  return (
    <ReviewCard title="Settings">
      <dl className="divide-y divide-border text-xs">
        {rows.map(({ target, value }) => {
          const label = sharedSettingLabel(target, names);
          const text = sharedValueText(target, value, names);
          return (
            <div
              key={JSON.stringify(target)}
              className="grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)] gap-3 px-3 py-2"
            >
              <dt className="truncate text-muted-foreground" title={label}>
                {label}
              </dt>
              <dd className="truncate text-foreground" title={text}>
                {text}
              </dd>
            </div>
          );
        })}
      </dl>
    </ReviewCard>
  );
}

function CommandItem({ item }: { item: SharedCommand }): ReactElement {
  if (item.setting === "environment")
    return (
      <li className="grid gap-1.5 px-3 py-2.5">
        <span className="text-xs font-medium">Workspace environment</span>
        {Object.entries(item.values).map(([name, value]) => (
          <code key={name} className="whitespace-pre-wrap break-all text-xs">
            {name}={JSON.stringify(value)}
          </code>
        ))}
      </li>
    );
  const actions = item.setting === "actions";
  return (
    <li className="grid gap-1.5 px-3 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="truncate text-xs font-medium text-foreground">
          {actions ? item.name : "Before worktree removal"}
        </span>
        {actions && item.runOnWorktreeCreate ? (
          <Badge variant="outline" className="font-normal text-muted-foreground">
            Runs on worktree creation
          </Badge>
        ) : null}
      </div>
      <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md border border-field-read-only-border bg-field-read-only px-2.5 py-1.5 font-mono text-xs text-foreground">
        {actions ? item.command : item.commands.join("\n")}
      </pre>
    </li>
  );
}

function CommandsCard({ items }: { items: readonly SharedCommand[] }): ReactElement | null {
  if (items.length === 0) return null;
  return (
    <ReviewCard title="Commands">
      <ul className="divide-y divide-border">
        {items.map((item) => (
          <CommandItem key={item.setting === "actions" ? item.id : item.setting} item={item} />
        ))}
      </ul>
    </ReviewCard>
  );
}

function WorkflowsCard({
  repoPath,
  workflows,
}: {
  repoPath: string;
  workflows: readonly SharedWorkflowFileReview[];
}): ReactElement | null {
  if (workflows.length === 0) return null;
  return (
    <ReviewCard title="Workflows" footer="New tasks can use these workflows.">
      <ul className="divide-y divide-border text-xs">
        {workflows.map((workflow) => {
          const path = checkoutPath(repoPath, workflow.path);
          return (
            <li key={workflow.path} className="flex min-w-0 items-baseline gap-3 px-3 py-2">
              {workflow.state === "valid" ? (
                <span className="shrink-0 font-medium text-foreground">{workflow.label}</span>
              ) : (
                <span className="shrink-0 text-destructive-muted">{workflow.problem.message}</span>
              )}
              <code className="min-w-0 truncate font-mono text-muted-foreground" title={path}>
                {path}
              </code>
            </li>
          );
        })}
      </ul>
    </ReviewCard>
  );
}

function trustReviewText(
  opening: boolean,
  workspaceName: string,
  review: RepoSharedSettingsReview,
) {
  const commandsOnly = review.trust === "commands_changed";
  if (opening) {
    const files = [];
    if (review.settings.state !== "missing") files.push(".openducktor.json");
    if (review.workflows.length) files.push("shared workflows");
    return {
      title: commandsOnly ? "Review commands" : "Do you trust this repository?",
      description: commandsOnly
        ? `The commands of ${workspaceName} changed since you trusted this repository. OpenDucktor runs them only after you trust them.`
        : `${workspaceName} contains ${files.join(" and ")}.`,
      confirm: "Trust and open",
    };
  }
  if (commandsOnly)
    return {
      title: `Trust the new commands of ${workspaceName}?`,
      description:
        "The repository commands changed. OpenDucktor runs them only after you trust them.",
      confirm: "Trust commands",
    };
  return {
    title: `Trust ${workspaceName}?`,
    description:
      "OpenDucktor then uses the settings and workflows of this repository and can run its commands.",
    confirm: "Trust repository",
  };
}

function ReviewedFiles({
  review,
  names,
}: {
  review: RepoSharedSettingsReview;
  names: SharedSettingNames;
}) {
  return (
    <>
      <SettingsCard rows={sharedSettingRows(review)} names={names} />
      <CommandsCard items={review.commands.items} />
      <WorkflowsCard repoPath={review.repoPath} workflows={review.workflows} />
      {review.settings.state === "valid" ? (
        <details className="text-xs">
          <summary className="cursor-pointer">Complete settings file</summary>
          <pre className="mt-2 overflow-auto whitespace-pre-wrap break-all">
            {JSON.stringify(review.settings.values, null, 2)}
          </pre>
        </details>
      ) : null}
      {review.workflows.map((workflow) =>
        workflow.state === "valid" ? (
          <details key={workflow.path} className="text-xs">
            <summary className="cursor-pointer">Review {workflow.label}</summary>
            <pre className="mt-2 overflow-auto whitespace-pre-wrap break-all">{workflow.text}</pre>
          </details>
        ) : null,
      )}
    </>
  );
}

/**
 * What trust applies: the settings of the repository with their values, its commands, and its
 * workflow files. The trust names the reviewed revision and commands, so a file that changed
 * since stops it.
 */
export function TrustReviewDialog({
  open,
  opening,
  scope,
  workspaceName,
  review,
  names,
  onOpenChange,
}: {
  open: boolean;
  opening?: { refreshing: boolean; retry: () => void };
  scope: WorkspaceCheckoutRef;
  workspaceName: string;
  review: RepoSharedSettingsReview;
  /** The labels that the settings show in place of IDs. */
  names: SharedSettingNames;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const trust = useSetSharedRepoTrust(scope);
  const runner = useRunners().data?.runners.find((row) => row.runnerId === scope.runnerId);
  const runnerName = runner?.displayName ?? scope.runnerId;
  const { title, description, confirm } = trustReviewText(!!opening, workspaceName, review);
  const [inspecting, setInspecting] = useState(false);
  const expanded = !opening || inspecting;
  const problems = checkoutReviewProblems(review);
  const pending = trust.isPending || !!opening?.refreshing;
  const decline = () => trust.mutate({ kind: "decline" }, { onSuccess: () => onOpenChange(false) });
  const setOpen = (next: boolean) => {
    if (trust.isPending) return;
    trust.reset();
    onOpenChange(next);
  };
  const grant = () =>
    trust.mutate(
      {
        kind: "trust",
        reviewRevision: review.reviewRevision,
        commandsDigest: review.commands.digest,
      },
      { onSuccess: () => onOpenChange(false) },
    );
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="max-w-xl overflow-hidden p-0"
        onOpenAutoFocus={focusDialogContent}
        closeButton={null}
      >
        <ConfirmHeader
          icon={ShieldCheck}
          title={title}
          description={description}
          className="p-4 sm:p-6"
        >
          <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <FolderGit2 aria-hidden="true" className="size-3.5 shrink-0" />
            <code className="truncate font-mono" title={review.repoPath}>
              {review.repoPath}
            </code>
          </div>
        </ConfirmHeader>
        <DialogBody className="flex min-h-0 flex-col gap-3 overflow-y-auto px-4 pb-4 sm:px-6 sm:pb-6">
          {problems.map((problem) => (
            <div key={problem.path} role="alert" className="text-sm text-destructive">
              {problem.message} {problem.nextAction}
            </div>
          ))}
          {opening && problems.length ? (
            <Button type="button" disabled={pending} variant="outline" onClick={opening.retry}>
              <RefreshCw /> Read files again
            </Button>
          ) : null}
          {opening ? (
            <Button
              type="button"
              variant="outline"
              className="h-auto whitespace-normal max-sm:px-2"
              aria-expanded={expanded}
              onClick={() => setInspecting(!expanded)}
            >
              <Eye />
              {expanded ? "Hide review" : "Review settings and commands"}
            </Button>
          ) : null}
          {expanded ? <ReviewedFiles review={review} names={names} /> : null}
          <Alert variant="warning" role="note">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>
              Trust only repositories that you know. Commands run on {runnerName}.
            </AlertDescription>
          </Alert>
          {trust.error ? (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>{errorMessage(trust.error)}</AlertDescription>
            </Alert>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-0 border-t border-border p-4 sm:px-6">
          {opening && (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              className="sm:mr-auto"
              onClick={() => setOpen(false)}
            >
              <X /> Close
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={opening ? decline : () => setOpen(false)}
          >
            {opening ? (
              <>
                <FolderGit2 /> Open without trusting
              </>
            ) : (
              <>
                <X /> Cancel
              </>
            )}
          </Button>
          <Button
            type="button"
            disabled={pending || problems.length > 0}
            aria-busy={trust.isPending}
            onClick={grant}
          >
            {trust.isPending ? (
              <Loader2 className="animate-spin" data-icon="inline-start" />
            ) : (
              <ShieldCheck data-icon="inline-start" />
            )}
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
