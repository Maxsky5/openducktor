import { REMOTE_SIDE_CHATS_CAPABILITY } from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import type { WorkspaceSession, WorkspaceSessionArchiveInput } from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ChevronDown, FolderGit2, LoaderCircle } from "lucide-react";
import { useState, type ReactElement, type ReactNode } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { ConfirmButton } from "@/components/features/confirm/confirm-button";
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
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import {
  earlyDialogResult,
  useEarlyDialogContent,
} from "@openducktor/frontend-core/queries/early-dialog-read";
import { workspaceSessionArchivePreviewQueryOptions } from "@openducktor/frontend-core/queries/workspace-session-archive";
import {
  ARCHIVE_CHAT_TEXT,
  canArchiveWorkspaceSession,
  effectiveWorktreeRemoval,
  isWorktreeChat,
  sharedWorktreeNotice,
  taskWorktreeNotice,
  worktreeArchiveConfirmation,
  worktreeArchiveNotice,
  type WorkspaceSessionArchivePreviewRead,
} from "@openducktor/frontend-core/workspace-sessions/workspace-session-archive-plan";
import { WorktreeArchivePreview } from "./worktree-archive-preview";

type Props = {
  open: boolean;
  workspaceId: string;
  record: WorkspaceSession;
  isArchiving: boolean;
  error?: Error | null;
  onArchive: (
    removeWorktree: boolean,
    confirmation?: WorkspaceSessionArchiveInput["worktreeConfirmation"],
  ) => void;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
};

export function WorkspaceSessionArchiveDialog({ record, ...props }: Props): ReactElement {
  if (isWorktreeChat(record)) {
    return <WorktreeArchiveDialog record={record} {...props} />;
  }
  return (
    <ArchiveDialog
      {...props}
      record={record}
      onConfirm={() => props.onArchive(false)}
      canArchive={!props.isArchiving}
    >
      <p className="text-sm text-muted-foreground">{ARCHIVE_CHAT_TEXT.repositoryFilesStay}</p>
    </ArchiveDialog>
  );
}

function WorktreeArchiveDialog({ workspaceId, record, ...props }: Props): ReactElement {
  const [wantsWorktreeRemoval, setWantsWorktreeRemoval] = useState(true);
  const queryClient = useQueryClient();
  const previewOptions = workspaceSessionArchivePreviewQueryOptions(workspaceId, record.id);
  const currentPreview = useQuery({ ...previewOptions, enabled: props.open });
  // A check that waits for the host connection also blocks Archive.
  const isChecking = currentPreview.fetchStatus !== "idle";
  const early = useEarlyDialogContent(
    props.open,
    isChecking,
    () => earlyDialogResult(queryClient, previewOptions) ?? null,
  );
  const isRefreshing = early !== null;
  const preview = {
    data: early ?? currentPreview.data,
    isSuccess: isRefreshing || currentPreview.isSuccess,
    isFetching: isChecking,
    error: isRefreshing ? null : currentPreview.error,
    refetch: currentPreview.refetch,
  };
  const removeWorktree = effectiveWorktreeRemoval(wantsWorktreeRemoval, preview);
  const sharedNotice = sharedWorktreeNotice(preview);
  const taskNotice = taskWorktreeNotice(preview);
  const canArchive = canArchiveWorkspaceSession({
    record,
    removeWorktree,
    preview,
    isArchiving: props.isArchiving,
    checking: isChecking,
  });
  return (
    <ArchiveDialog
      {...props}
      record={record}
      canArchive={canArchive}
      isRefreshing={
        isRefreshing &&
        canArchiveWorkspaceSession({
          record,
          removeWorktree,
          preview,
          isArchiving: props.isArchiving,
          checking: false,
        })
      }
      loading={isChecking && preview.data === undefined && !props.isArchiving}
      removeWorktree={removeWorktree}
      onConfirm={() =>
        props.onArchive(
          removeWorktree,
          worktreeArchiveConfirmation(record, removeWorktree, preview),
        )
      }
    >
      {isChecking && !isRefreshing && (
        <p role="status" className="text-sm text-muted-foreground">
          {ARCHIVE_CHAT_TEXT.checkingWorktree}
        </p>
      )}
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

function ArchiveDialog({
  open,
  record,
  isArchiving,
  error,
  onClose,
  onCloseAutoFocus,
  onConfirm,
  canArchive,
  removeWorktree = false,
  isRefreshing,
  loading = false,
  children,
}: Omit<Props, "workspaceId" | "onArchive"> & {
  onConfirm: () => void;
  canArchive: boolean;
  removeWorktree?: boolean;
  /** Archive waits only for a check that runs behind early content. Without a check, undefined. */
  isRefreshing?: boolean;
  loading?: boolean;
  children: ReactNode;
}): ReactElement {
  const supportsSideChats = useHostCapability(REMOTE_SIDE_CHATS_CAPABILITY);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !isArchiving) onClose();
      }}
    >
      <DialogContent
        loading={loading}
        guardsOpening={isRefreshing !== undefined}
        loadingLabel="Loading worktree details…"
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
              <Collapsible>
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
                {supportsSideChats
                  ? ARCHIVE_CHAT_TEXT.stopsWorkAndSideChats
                  : ARCHIVE_CHAT_TEXT.stopsWork}
              </p>
              {children}
              {error && (
                <p role="alert" className="text-sm text-destructive-muted">
                  {errorMessage(error)}
                </p>
              )}
            </DialogBody>
            <DialogFooter className="mt-0 border-t border-border px-5 py-4">
              <Button type="button" variant="outline" disabled={isArchiving} onClick={onClose}>
                Cancel
              </Button>
              <ConfirmButton
                type="submit"
                variant={removeWorktree ? "destructive" : "default"}
                disabled={!canArchive}
                isRefreshing={isRefreshing === true}
                refreshingLabel={ARCHIVE_CHAT_TEXT.checkingWorktree}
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
              </ConfirmButton>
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
  preview: WorkspaceSessionArchivePreviewRead;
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
