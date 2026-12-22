import type { RunnerWorkspaceRef, WorkspaceRecord, WorkspaceSession } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { repoBranchesQueryOptions } from "@openducktor/frontend-core/queries/git";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { workspaceSessionListQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import {
  ARCHIVED_CHATS_TEXT,
  filterWorkspaceSessions,
  isArchivedWorktreeRemoved,
  useRestoreWorkspaceSession,
} from "@openducktor/frontend-core/workspace-sessions/archived-workspace-sessions";
import {
  workspaceCheckoutMissingMessage,
  workspaceCheckoutRef,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useQuery } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { type ReactElement, type ReactNode, useId, useState } from "react";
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
import { ArchivedSessionRow } from "./workspace-session-archived-row";
import { ArchivedSideChat, useArchivedSideChat } from "./workspace-session-archived-side-chat";

type HistoryDialogProps = {
  /** The archived side chat that a session link opens. */
  initialSideChatId?: string | undefined;
  /** The archived session that the dialog shows first and marks. */
  initialSessionId?: string | undefined;
  workspace: Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkout">;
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
  const checkout = workspaceCheckoutRef(workspace);
  const frame = { onClose, onCloseAutoFocus };
  if (checkout === null) {
    return (
      <ArchiveDialogFrame {...frame}>
        <p role="alert" className="text-sm text-destructive">
          {workspaceCheckoutMissingMessage(workspace.workspaceName)}
        </p>
      </ArchiveDialogFrame>
    );
  }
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
      checkout={checkout}
      markedSessionId={initialSessionId}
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
        <DialogBody className="mt-4 flex min-h-0 flex-col gap-3">{children}</DialogBody>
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
  checkout,
  markedSessionId,
  onOpenSession,
  ...frame
}: FrameProps & {
  checkout: RunnerWorkspaceRef;
  markedSessionId: string | undefined;
  onOpenSession: (record: WorkspaceSession) => void;
}): ReactElement {
  const { workspaceId } = checkout;
  const filterId = useId();
  const [filter, setFilter] = useState("");
  const archived = useQuery(workspaceSessionListQueryOptions(workspaceId, true));
  const needsTarget = archived.data?.some(isArchivedWorktreeRemoved) ?? false;
  const repoConfig = useQuery({ ...repoConfigQueryOptions(workspaceId), enabled: needsTarget });
  const branches = useQuery({ ...repoBranchesQueryOptions(checkout), enabled: needsTarget });
  const restore = useRestoreWorkspaceSession(checkout, {
    onRestored: (record) =>
      toast.success("Session restored", {
        description: workspaceSessionTitle(record),
        action: { label: "Open", onClick: () => onOpenSession(record) },
      }),
  });
  const sessions = archived.data ? filterWorkspaceSessions(archived.data, filter) : [];
  const busy = archived.isFetching || restore.isPending;
  const isSettled = archived.isSuccess && !busy;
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
      {branches.isError ? (
        <ReadFailure
          error={branches.error}
          retryLabel="Retry branches"
          disabled={branches.isFetching}
          onRetry={() => void branches.refetch()}
        />
      ) : null}
      {sessions.length > 0 ? (
        // The right margin takes in the scrollbar gutter, so Restore ends in line with the filter.
        // A restore disables every row. The rows fade only when it takes long, so they do not flash.
        <ul className="-mr-4.5 -ml-2 max-h-[min(60vh,34rem)] overflow-y-auto [&_button]:transition-opacity [&_button:disabled]:delay-300">
          {sessions.map((record) => (
            <li
              key={record.id}
              ref={record.id === markedSessionId ? scrollIntoViewOnce : undefined}
              data-session-marked={record.id === markedSessionId || undefined}
              className="group px-2"
            >
              <ArchivedSessionRow
                record={record}
                defaultTarget={repoConfig.data?.defaultTargetBranch ?? null}
                branches={branches.data ?? []}
                restore={restore}
                busy={busy}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {isSettled && sessions.length === 0 ? (
        <p role="status" className="py-10 text-center text-sm text-muted-foreground">
          {archived.data.length === 0 ? ARCHIVED_CHATS_TEXT.empty : ARCHIVED_CHATS_TEXT.noMatch}
        </p>
      ) : null}
    </ArchiveDialogFrame>
  );
}

/** Shows the marked session when the list first renders it. */
const scrollIntoViewOnce = (element: HTMLLIElement | null): void => {
  element?.scrollIntoView?.({ block: "nearest" });
};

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
