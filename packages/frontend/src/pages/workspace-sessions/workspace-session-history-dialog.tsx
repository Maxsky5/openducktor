import type {
  GitBranch,
  GitTargetBranch,
  WorkspaceRecord,
  WorkspaceSession,
} from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { repoBranchesQueryOptions } from "@openducktor/frontend-core/queries/git";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { workspaceSessionListQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import {
  ARCHIVED_CHATS_TEXT,
  isArchivedWorktreeRemoved,
  useRestoreWorkspaceSession,
} from "@openducktor/frontend-core/workspace-sessions/archived-workspace-sessions";
import { runnerBlockReason } from "@openducktor/frontend-core/connection/runner-selection";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { onlineWorkspaceRunners } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useQueries, useQuery } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { type ReactElement, type ReactNode, useCallback, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ToolbarSearchField } from "@/components/ui/search-field";
import { useSessionListGate } from "@openducktor/frontend-core/queries/session-list-gate";
import { ArchivedSessionList } from "./workspace-session-archived-list";
import { ArchivedSideChat, useArchivedSideChat } from "./workspace-session-archived-side-chat";

const NO_BRANCHES: GitBranch[] = [];

type HistoryDialogProps = {
  /** The archived side chat that a session link opens. */
  initialSideChatId?: string | undefined;
  /** The archived session that the dialog shows first and marks. */
  initialSessionId?: string | undefined;
  workspace: Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkouts">;
  onOpenSession: (record: WorkspaceSession) => void;
  onClose: () => void;
  onCloseAutoFocus?: ((event: Event) => void) | undefined;
};

export function WorkspaceSessionHistoryDialog({
  workspace,
  initialSideChatId,
  initialSessionId,
  onOpenSession,
  onClose,
  onCloseAutoFocus,
}: HistoryDialogProps): ReactElement {
  const [sideChatId, setSideChatId] = useState(initialSideChatId ?? null);
  const frame = { onClose, onCloseAutoFocus };
  if (sideChatId !== null) {
    return (
      <ArchivedSideChatDialog
        {...frame}
        workspaceId={workspace.workspaceId}
        sideChatId={sideChatId}
        onBack={() => setSideChatId(null)}
      />
    );
  }
  return (
    <ArchivedSessionsDialog
      {...frame}
      workspace={workspace}
      initialSessionId={initialSessionId}
      onOpenSession={onOpenSession}
    />
  );
}

type FrameProps = Pick<HistoryDialogProps, "onClose" | "onCloseAutoFocus">;

function ArchiveDialogFrame({
  className,
  loading,
  children,
  onClose,
  onCloseAutoFocus,
}: FrameProps & {
  className?: string;
  loading?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={className}
        // The top edge stays in place, so the filter does not move while the list gets shorter.
        positionerClassName="sm:items-start sm:pt-[12vh]"
        loading={loading}
        loadingLabel={ARCHIVED_CHATS_TEXT.loading}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>{ARCHIVED_CHATS_TEXT.title}</DialogTitle>
          <DialogDescription className="sr-only">
            {ARCHIVED_CHATS_TEXT.description}
          </DialogDescription>
        </DialogHeader>
        {/* Children own their own scrollers; keep -mx-6 px-6 + overflow-hidden so ArchivedSessionList's -mr-4.5 fits without an outer gutter. */}
        <DialogBody className="-mx-6 flex flex-col gap-3 overflow-hidden px-6 pt-4">
          {children}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function ArchivedSideChatDialog({
  workspaceId,
  sideChatId,
  onBack,
  ...frame
}: FrameProps & {
  workspaceId: string;
  sideChatId: string;
  onBack: () => void;
}): ReactElement {
  const { row, error, loading } = useArchivedSideChat(workspaceId, sideChatId);
  return (
    <ArchiveDialogFrame {...frame} className="sm:max-w-3xl" loading={loading}>
      <Button className="self-start" size="sm" variant="outline" onClick={onBack}>
        Back to archived sessions
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(error)}
        </p>
      ) : null}
      {row ? <ArchivedSideChat row={row} /> : null}
      {!row && !error && !loading ? (
        <p role="alert">This archived side chat is unavailable.</p>
      ) : null}
    </ArchiveDialogFrame>
  );
}

function ArchivedSessionsDialog({
  workspace,
  initialSessionId,
  onOpenSession,
  ...frame
}: FrameProps & {
  workspace: HistoryDialogProps["workspace"];
  initialSessionId: string | undefined;
  onOpenSession: (record: WorkspaceSession) => void;
}): ReactElement {
  const { workspaceId } = workspace;
  const filterId = useId();
  const [filter, setFilter] = useState("");
  const archived = useQuery({
    ...workspaceSessionListQueryOptions(workspaceId, true),
    ...useSessionListGate(workspace),
  });
  const runners = useRunners();
  const needsTarget = new Set(
    archived.data?.filter(isArchivedWorktreeRemoved).map((record) => record.runnerId),
  );
  const targets = onlineWorkspaceRunners(workspace, runners.data?.runners ?? []).filter(
    ({ runnerId }) => needsTarget.has(runnerId),
  );
  const configs = useQueries({
    queries: targets.map(({ runnerId }) => repoConfigQueryOptions(workspaceId, runnerId)),
  });
  const branches = useQueries({
    queries: targets.map(({ runnerId }) => repoBranchesQueryOptions({ workspaceId, runnerId })),
  });
  const restore = useRestoreWorkspaceSession(workspaceId);
  const { mutateAsync } = restore;
  // The promise settles also after the dialog closed, so each restore reports its result.
  const restoreSession = useCallback(
    (record: WorkspaceSession, targetBranch?: GitTargetBranch): void => {
      const title = workspaceSessionTitle(record);
      mutateAsync({
        sessionId: record.id,
        runnerId: record.runnerId,
        ...(targetBranch && { targetBranch }),
      }).then(
        (restored) =>
          toast.success("Session restored", {
            description: title,
            action: { label: "Open", onClick: () => onOpenSession(restored) },
          }),
        (error) =>
          toast.error(`Could not restore "${title}"`, { description: errorMessage(error) }),
      );
    },
    [mutateAsync, onOpenSession],
  );
  const settled = archived.isSuccess && !archived.isFetching;
  const sessions = archived.data ?? [];
  return (
    <ArchiveDialogFrame {...frame} loading={archived.isPending}>
      <ToolbarSearchField
        id={filterId}
        size="lg"
        label={ARCHIVED_CHATS_TEXT.filterLabel}
        placeholder={ARCHIVED_CHATS_TEXT.filterPlaceholder}
        value={filter}
        onValueChange={setFilter}
        listAttributes={{ role: "searchbox" }}
      />
      {archived.isFetching ? (
        // A refresh keeps the rows, so only assistive tech hears it.
        <p role="status" className="sr-only">
          {ARCHIVED_CHATS_TEXT.loading}
        </p>
      ) : null}
      {archived.isError ? (
        <ReadFailure
          error={archived.error}
          retryLabel="Retry"
          disabled={archived.isFetching}
          onRetry={() => void archived.refetch()}
        />
      ) : null}
      {targets.map(({ runnerId }, index) => {
        const failed = [configs[index], branches[index]].find((result) => result?.isError);
        return failed?.error ? (
          <ReadFailure
            key={runnerId}
            error={failed.error}
            retryLabel={failed === branches[index] ? "Retry branches" : "Retry settings"}
            disabled={failed.isFetching}
            onRetry={() => void failed.refetch()}
          />
        ) : null;
      })}
      {sessions.length > 0 ? (
        <ArchivedSessionList
          sessions={sessions}
          filter={filter}
          settled={settled}
          initialSessionId={initialSessionId}
          restoreTarget={(record) => {
            const index = targets.findIndex((row) => row.runnerId === record.runnerId);
            return {
              defaultTarget: configs[index]?.data?.defaultTargetBranch ?? null,
              branches: branches[index]?.data ?? NO_BRANCHES,
              blocked:
                runners.error?.message ??
                runnerBlockReason(runners.data, record.runnerId, workspace),
            };
          }}
          restoringId={restore.isPending ? restore.variables.sessionId : null}
          onRestore={restoreSession}
        />
      ) : null}
      {sessions.length === 0 && settled ? (
        <p role="status" className="py-10 text-center text-sm text-muted-foreground">
          {ARCHIVED_CHATS_TEXT.empty}
        </p>
      ) : null}
    </ArchiveDialogFrame>
  );
}

function ReadFailure({
  error,
  retryLabel,
  disabled,
  onRetry,
}: {
  error: Error;
  retryLabel: string;
  disabled: boolean;
  onRetry: () => void;
}): ReactElement {
  return (
    <div role="alert" className="flex items-center gap-3">
      <p className="min-w-0 flex-1 text-sm text-destructive">{errorMessage(error)}</p>
      <Button variant="outline" size="sm" disabled={disabled} onClick={onRetry}>
        <RotateCcw />
        {retryLabel}
      </Button>
    </div>
  );
}
