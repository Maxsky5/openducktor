import type {
  WorkspaceSession,
  WorkspaceSessionArchiveInput,
  WorkspaceSessionArchivePreview,
} from "@openducktor/contracts";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  Archive,
  ChevronDown,
  Folder,
  FolderGit2,
  LoaderCircle,
  TriangleAlert,
} from "lucide-react";
import { useState, type ReactElement, type ReactNode } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SwitchCard } from "@/components/ui/switch-card";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { workspaceSessionArchivePreviewQueryOptions } from "@openducktor/frontend-core/queries/workspace-session-archive";
import {
  ARCHIVE_CHAT_TEXT,
  canArchiveWorkspaceSession,
  effectiveWorktreeRemoval,
  isSessionFolderChat,
  isWorktreeChat,
  type SessionFolderArchivePlan,
  sessionFolderArchivePlan,
  sharedWorktreeNotice,
  taskWorktreeNotice,
  worktreeArchiveConfirmation,
  worktreeArchiveNotice,
} from "@openducktor/frontend-core/workspace-sessions/workspace-session-archive-plan";
import { ArchivePreviewError, WorktreeArchivePreview } from "./worktree-archive-preview";

/** What the user chose to do with the files of the session. */
export type ArchiveSessionFiles = Pick<
  WorkspaceSessionArchiveInput,
  "removeWorktree" | "worktreeConfirmation" | "removeSessionFolder"
>;

type Props = {
  open: boolean;
  workspaceId: string;
  record: WorkspaceSession;
  isArchiving: boolean;
  onArchive: (files: ArchiveSessionFiles) => void;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
};

export function WorkspaceSessionArchiveDialog({ record, ...props }: Props): ReactElement {
  if (isWorktreeChat(record)) {
    return <WorktreeArchiveDialog record={record} {...props} />;
  }
  if (isSessionFolderChat(record)) {
    return <SessionFolderArchiveDialog record={record} {...props} />;
  }
  return (
    <ArchiveDialog
      {...props}
      record={record}
      onConfirm={() => props.onArchive({ removeWorktree: false })}
      canArchive={!props.isArchiving}
    >
      <p className="text-sm text-muted-foreground">{ARCHIVE_CHAT_TEXT.repositoryFilesStay}</p>
    </ArchiveDialog>
  );
}

function WorktreeArchiveDialog({ workspaceId, record, ...props }: Props): ReactElement {
  const [wantsWorktreeRemoval, setWantsWorktreeRemoval] = useState(true);
  const preview = useQuery({
    ...workspaceSessionArchivePreviewQueryOptions(workspaceId, record.id),
    enabled: props.open,
  });
  const isChecking = preview.isFetching;
  const removeWorktree = effectiveWorktreeRemoval(wantsWorktreeRemoval, preview);
  const sharedNotice = sharedWorktreeNotice(preview);
  const taskNotice = taskWorktreeNotice(preview);
  const canArchive = canArchiveWorkspaceSession({
    record,
    removeWorktree,
    preview,
    isArchiving: props.isArchiving,
  });
  return (
    <ArchiveDialog
      {...props}
      record={record}
      canArchive={canArchive}
      loading={isChecking && preview.data === undefined && !props.isArchiving}
      deletesFiles={removeWorktree}
      onConfirm={() =>
        props.onArchive({
          removeWorktree,
          worktreeConfirmation: worktreeArchiveConfirmation(record, removeWorktree, preview),
        })
      }
    >
      <SwitchCard
        icon={FolderGit2}
        label={ARCHIVE_CHAT_TEXT.removeWorktree}
        checked={removeWorktree}
        onCheckedChange={setWantsWorktreeRemoval}
        disabled={props.isArchiving || sharedNotice !== null || taskNotice !== null}
      >
        {sharedNotice && <p className="text-sm text-muted-foreground">{sharedNotice}</p>}
        {taskNotice && <p className="text-sm text-muted-foreground">{taskNotice}</p>}
        <ArchiveWorktreeNotice removeWorktree={removeWorktree} preview={preview} />
        <WorktreeArchivePreview preview={preview} removeWorktree={removeWorktree} />
      </SwitchCard>
    </ArchiveDialog>
  );
}

function SessionFolderArchiveDialog({ workspaceId, record, ...props }: Props): ReactElement | null {
  const [wantsDeletion, setWantsDeletion] = useState(false);
  const preview = useQuery({
    ...workspaceSessionArchivePreviewQueryOptions(workspaceId, record.id),
    enabled: props.open,
  });
  const plan = sessionFolderArchivePlan(record, wantsDeletion, preview);
  const deletion = sessionFolderArchivePlan(record, true, preview);
  if (plan === null) return null;
  const { removeSessionFolder } = plan;
  return (
    <ArchiveDialog
      {...props}
      record={record}
      canArchive={canArchiveWorkspaceSession({
        record,
        removeWorktree: false,
        deletesSessionFolder: plan.deletes,
        preview,
        isArchiving: props.isArchiving,
      })}
      loading={preview.isFetching && preview.data === undefined && !props.isArchiving}
      loadingLabel={ARCHIVE_CHAT_TEXT.checkingSessionFolder}
      showsFolder
      deletesFiles={plan.deletes}
      onConfirm={() => props.onArchive({ removeWorktree: false, removeSessionFolder })}
    >
      <SwitchCard
        icon={Folder}
        label={ARCHIVE_CHAT_TEXT.deleteSessionFolder}
        checked={plan.deletes}
        onCheckedChange={setWantsDeletion}
        disabled={props.isArchiving || !plan.canDelete}
      >
        {/* The text of the deletion keeps its place, so the switch does not move the dialog. */}
        <div className="grid *:[grid-area:1/1]">
          <SessionFolderNotices plan={plan} />
          {plan.canDelete && !plan.deletes && deletion && (
            <div className="invisible" aria-hidden="true">
              <SessionFolderNotices plan={deletion} />
            </div>
          )}
        </div>
        <ArchivePreviewError preview={preview} />
      </SwitchCard>
    </ArchiveDialog>
  );
}

function SessionFolderNotices({ plan }: { plan: SessionFolderArchivePlan }): ReactElement {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">{plan.notice}</p>
      {plan.archivedNotice && !plan.deletes && (
        <p className="text-sm text-muted-foreground">{plan.archivedNotice}</p>
      )}
      {plan.archivedNotice && plan.deletes && (
        <p role="alert" className="flex items-start gap-2 text-sm text-destructive-muted">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {plan.archivedNotice}
        </p>
      )}
    </div>
  );
}

function ArchiveDialog({
  open,
  record,
  isArchiving,
  onClose,
  onCloseAutoFocus,
  onConfirm,
  canArchive,
  deletesFiles = false,
  showsFolder = false,
  loading = false,
  loadingLabel = ARCHIVE_CHAT_TEXT.checkingWorktree,
  children,
}: Omit<Props, "workspaceId" | "onArchive"> & {
  onConfirm: () => void;
  canArchive: boolean;
  deletesFiles?: boolean;
  /** Opens the working folder section, because the option of the dialog is about this folder. */
  showsFolder?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !isArchiving) onClose();
      }}
    >
      <DialogContent
        loading={loading}
        loadingLabel={loadingLabel}
        className="p-0 sm:max-w-lg"
        closeButton={isArchiving ? null : undefined}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (canArchive) onConfirm();
          }}
        >
          <DialogHeader className="border-b border-border px-5 py-4 pr-12">
            <DialogTitle>{ARCHIVE_CHAT_TEXT.title}</DialogTitle>
            <DialogDescription>{ARCHIVE_CHAT_TEXT.description}</DialogDescription>
            <div className="flex min-w-0 items-center gap-2 pt-2 text-sm font-medium">
              <AgentRuntimeIcon runtimeKind={record.runtimeKind} className="size-4 shrink-0" />
              <span className="break-words">{workspaceSessionTitle(record)}</span>
            </div>
          </DialogHeader>
          <fieldset disabled={isArchiving} className="flex min-h-0 flex-1 flex-col border-0 p-0">
            <DialogBody className="flex flex-col gap-4 px-5 py-4">
              <Collapsible defaultOpen={showsFolder}>
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="ghost" size="sm" className="group -ml-2 gap-1.5">
                    <ChevronDown
                      className="transition-transform group-data-[state=open]:rotate-180"
                      aria-hidden="true"
                    />
                    Working folder
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <p className="break-all pt-2 font-mono text-xs leading-5 text-muted-foreground">
                    {record.executionTarget.workingDirectory}
                  </p>
                </CollapsibleContent>
              </Collapsible>
              <p className="text-sm text-muted-foreground">
                {ARCHIVE_CHAT_TEXT.stopsWorkAndSideChats}
              </p>
              {children}
            </DialogBody>
            <DialogFooter className="mt-0 border-t border-border px-5 py-4">
              <Button type="button" variant="outline" disabled={isArchiving} onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant={deletesFiles ? "destructive" : "default"}
                disabled={!canArchive}
                aria-busy={isArchiving}
              >
                {isArchiving ? (
                  <LoaderCircle
                    data-icon="inline-start"
                    className="animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Archive data-icon="inline-start" aria-hidden="true" />
                )}
                {isArchiving ? ARCHIVE_CHAT_TEXT.confirming : ARCHIVE_CHAT_TEXT.confirm}
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ArchiveWorktreeNotice({
  removeWorktree,
  preview,
}: {
  removeWorktree: boolean;
  preview: UseQueryResult<WorkspaceSessionArchivePreview>;
}): ReactElement | null {
  const notice = worktreeArchiveNotice(removeWorktree, preview);
  if (notice.kind !== "delete_branch")
    return <p className="text-sm text-muted-foreground">{notice.text}</p>;
  // A failed check shows its own error and retry.
  if (notice.branchName === null) return null;
  return (
    <p className="text-sm text-muted-foreground">
      Branch <span className="font-mono">{notice.branchName}</span> {notice.consequence}
    </p>
  );
}
