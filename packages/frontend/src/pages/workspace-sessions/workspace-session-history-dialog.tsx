import { formatSessionLink } from "@openducktor/contracts";
import { isSubagentChat, useSubagentInventory } from "@openducktor/frontend-core/queries/subagents";
import { childTree, sideChatRow } from "@openducktor/frontend-core/sessions/side-chat-model";
import {
  type SideChatRow,
  useSideChatInventory,
  sideChatAddress,
} from "@openducktor/frontend-core/sessions/side-chats";
import { SESSION_LINK_COPIED_MESSAGE } from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";
import { ChildRuntimeIcon, SessionChildRows } from "@/features/session-panels/session-child-list";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { AgentChatSurface } from "@/components/features/agents/agent-chat/agent-chat";
import { useSessionTranscriptSurfaceModel } from "@/components/features/agents/agent-chat/readonly-transcript/use-session-transcript-surface-model";
import { ShortcutScope, ShortcutButton } from "@/features/shortcuts/shortcut-controls";

import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";

import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { LoaderCircle, RotateCcw } from "lucide-react";
import { type ComponentProps, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { RunnerWorkspaceRef, WorkspaceRecord } from "@openducktor/contracts";
import {
  workspaceCheckoutMissingMessage,
  workspaceCheckoutRef,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { repoBranchesQueryOptions } from "@openducktor/frontend-core/queries/git";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { workspaceSessionListQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import {
  ARCHIVED_CHATS_TEXT,
  filterWorkspaceSessions,
  isArchivedWorktreeRemoved,
  useRestoreWorkspaceSession,
  workspaceSessionRoleName,
} from "@openducktor/frontend-core/workspace-sessions/archived-workspace-sessions";
import { WorkspaceSessionRemovedWorktreeTarget } from "./workspace-session-removed-worktree-target";

type HistoryDialogProps = {
  initialSideChatId?: string | null | undefined;
  /** The archived session that the dialog shows first and marks. */
  initialSessionId?: string | undefined;
  workspace: Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkout">;
  onClose: () => void;
  onCloseAutoFocus?: ((event: Event) => void) | undefined;
};

export function WorkspaceSessionHistoryDialog({
  workspace,
  initialSideChatId,
  initialSessionId,
  onClose,
  onCloseAutoFocus,
}: HistoryDialogProps) {
  const checkout = workspaceCheckoutRef(workspace);
  if (checkout === null) {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
          <DialogHeader>
            <DialogTitle>{ARCHIVED_CHATS_TEXT.title}</DialogTitle>
            <DialogDescription>{ARCHIVED_CHATS_TEXT.description}</DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            <p role="alert" className="text-sm text-destructive">
              {workspaceCheckoutMissingMessage(workspace.workspaceName)}
            </p>
          </DialogBody>
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <ArchivedSessionsDialog
      checkout={checkout}
      initialSideChatId={initialSideChatId}
      initialSessionId={initialSessionId}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  );
}

function useArchivedSideChats(workspaceId: string) {
  const { sideChats, ready, supported, error } = useSideChatInventory({ workspaceId });
  const delegated = useSubagentInventory({ workspaceId });
  const rows = useMemo(() => {
    const byParent = new Map<string, SideChatRow[]>();
    const byId = new Map<string, SideChatRow>();
    const owners = [...sideChats, ...delegated.children];
    const tree = childTree(owners);
    for (const chat of owners) {
      if (chat.parent.kind !== "workspace_session" || !chat.used || !chat.readOnly) continue;
      const row = sideChatRow(chat, undefined);
      byId.set(chat.id, row);
      const parent = tree.root(chat.parent);
      if (parent.kind !== "workspace_session") continue;
      const siblings = byParent.get(parent.sessionId);
      if (siblings) siblings.push(row);
      else byParent.set(parent.sessionId, [row]);
    }
    for (const siblings of byParent.values())
      siblings.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    return { byId, byParent };
  }, [sideChats, delegated.children]);
  return {
    ...rows,
    error: error ?? delegated.error,
    loading: (supported && !ready && !error) || (!delegated.ready && !delegated.error),
  };
}

function useArchivedSessionList(checkout: RunnerWorkspaceRef) {
  const { workspaceId } = checkout;
  const archived = useQuery(workspaceSessionListQueryOptions(workspaceId, true));
  const needsTarget = archived.data?.some(isArchivedWorktreeRemoved) ?? false;
  const repoConfig = useQuery({ ...repoConfigQueryOptions(workspaceId), enabled: needsTarget });
  const defaultTarget = repoConfig.data?.defaultTargetBranch ?? null;
  const branches = useQuery({
    ...repoBranchesQueryOptions(checkout),
    enabled: needsTarget,
  });
  const [filter, setFilter] = useState("");
  const filteredSessions = archived.data
    ? filterWorkspaceSessions(archived.data, filter)
    : undefined;
  const restore = useRestoreWorkspaceSession(checkout);
  const isArchiveSettled = archived.isSuccess && !archived.isFetching && !restore.isPending;
  return {
    archived,
    defaultTarget,
    branches,
    filter,
    setFilter,
    filteredSessions,
    restore,
    settledTotal: isArchiveSettled ? archived.data.length : null,
  };
}

function ArchivedSessionsDialog({
  checkout,
  initialSideChatId,
  initialSessionId,
  onClose,
  onCloseAutoFocus,
}: Omit<HistoryDialogProps, "workspace"> & { checkout: RunnerWorkspaceRef }) {
  const { workspaceId } = checkout;
  const [selectedId, setSelectedId] = useState(initialSideChatId ?? null);
  const inventory = useArchivedSideChats(workspaceId);
  const selected = selectedId ? inventory.byId.get(selectedId) : undefined;
  const list = useArchivedSessionList(checkout);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={selectedId ? "sm:max-w-3xl" : undefined}
        loading={selectedId ? inventory.loading : list.archived.isPending}
        loadingLabel="Loading archived sessions…"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>{ARCHIVED_CHATS_TEXT.title}</DialogTitle>
          <DialogDescription>{ARCHIVED_CHATS_TEXT.description}</DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 flex min-h-0 flex-col gap-4">
          {inventory.error && (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(inventory.error)}
            </p>
          )}
          {selectedId ? (
            <>
              <Button
                className="self-start"
                size="sm"
                variant="outline"
                onClick={() => setSelectedId(null)}
              >
                Back to archived sessions
              </Button>
              {selected ? (
                <ArchivedSideChat row={selected} />
              ) : (
                !inventory.error &&
                !inventory.loading && <p role="alert">This archived side chat is unavailable.</p>
              )}
            </>
          ) : (
            <ArchivedSessionList
              workspaceId={workspaceId}
              markedSessionId={initialSessionId}
              list={list}
              byParent={inventory.byParent}
              onOpen={setSelectedId}
            />
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function ArchivedSessionList({
  workspaceId,
  markedSessionId,
  list,
  byParent,
  onOpen,
}: {
  workspaceId: string;
  markedSessionId?: string | undefined;
  list: ReturnType<typeof useArchivedSessionList>;
  byParent: ReadonlyMap<string, SideChatRow[]>;
  onOpen: (id: string) => void;
}) {
  const {
    archived,
    defaultTarget,
    branches,
    filter,
    setFilter,
    filteredSessions,
    restore,
    settledTotal,
  } = list;
  return (
    <>
      <Input
        type="search"
        aria-label={ARCHIVED_CHATS_TEXT.filterLabel}
        placeholder={ARCHIVED_CHATS_TEXT.filterPlaceholder}
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        className="shrink-0"
      />
      <div className="flex max-h-96 flex-col gap-2 overflow-y-auto p-1">
        <ArchivedListProblems archived={archived} branches={branches} restore={restore} />
        {filteredSessions?.map((record) => (
          <div
            key={record.id}
            ref={record.id === markedSessionId ? scrollIntoViewOnce : undefined}
            data-marked={record.id === markedSessionId || undefined}
            className="rounded-lg border border-border data-[marked]:border-primary"
          >
            <ArchivedSessionRow
              workspaceId={workspaceId}
              record={record}
              defaultTarget={defaultTarget}
              branches={branches}
              restore={restore}
              listFetching={archived.isFetching}
            />
            {["Side chats", "Subagents"].map((title) => (
              <SessionChildRows
                key={title}
                title={title}
                rows={(byParent.get(record.id) ?? []).filter(
                  (row) => isSubagentChat(row.sideChat) === (title === "Subagents"),
                )}
                onOpen={(row) => {
                  if ("sideChat" in row) onOpen(row.sideChat.id);
                }}
              />
            ))}
          </div>
        ))}
        {settledTotal !== null ? (
          <ArchivedListEnd total={settledTotal} shown={filteredSessions?.length ?? 0} />
        ) : null}
      </div>
    </>
  );
}

/** Shows the marked session when the list first renders it. */
const scrollIntoViewOnce = (element: HTMLDivElement | null) => {
  element?.scrollIntoView?.({ block: "nearest" });
};

type ArchivedSession = NonNullable<ReturnType<typeof filterWorkspaceSessions>>[number];
type RemovedWorktreeTargetProps = ComponentProps<typeof WorkspaceSessionRemovedWorktreeTarget>;

/** One archived chat with its Restore button, and its target branch when its worktree is gone. */
function ArchivedSessionRow({
  workspaceId,
  record,
  defaultTarget,
  branches,
  restore,
  listFetching,
}: {
  workspaceId: string;
  record: ArchivedSession;
  defaultTarget: RemovedWorktreeTargetProps["defaultTarget"];
  branches: RemovedWorktreeTargetProps["branches"];
  restore: ReturnType<typeof useRestoreWorkspaceSession>;
  listFetching: boolean;
}) {
  const title = workspaceSessionTitle(record);
  const root = useRef<HTMLDivElement>(null);
  const shortcutOwner = useLocalShortcuts(root, [
    {
      id: "chat-restore" as const,
      run: () => restore.mutate(record.id),
      disabledReason: restore.isPending || listFetching ? "Restore is pending." : null,
      localOnly: true,
    },
  ]);
  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <div ref={root} className="flex items-center gap-4 p-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{title}</p>
          <p
            className="truncate text-xs text-muted-foreground"
            title={record.executionTarget.workingDirectory}
          >
            {workspaceSessionRoleName(record)} · {record.executionTarget.workingDirectory}
          </p>
          {isArchivedWorktreeRemoved(record) && (
            <WorkspaceSessionRemovedWorktreeTarget
              workspaceId={workspaceId}
              record={record}
              defaultTarget={defaultTarget}
              branches={branches}
              disabled={restore.isPending}
              // A new target answers the last restore failure.
              onSaved={restore.reset}
            />
          )}
        </div>
        <ShortcutButton
          shortcutId="chat-restore"
          size="sm"
          variant="outline"
          disabled={restore.isPending || listFetching}
          aria-label={`Restore ${title}`}
          onClick={() => restore.mutate(record.id)}
        >
          {restore.isPending && restore.variables === record.id ? (
            <LoaderCircle className="animate-spin" />
          ) : (
            <RotateCcw />
          )}
          {ARCHIVED_CHATS_TEXT.restore}
        </ShortcutButton>
      </div>
    </ShortcutScope>
  );
}

/** The loading line and the failures above the archived chats, each with its retry. */
function ArchivedListProblems({
  archived,
  branches,
  restore,
}: {
  archived: UseQueryResult<unknown>;
  branches: UseQueryResult<unknown>;
  restore: Pick<ReturnType<typeof useRestoreWorkspaceSession>, "error">;
}) {
  return (
    <>
      {(archived.isPending || archived.isFetching) && (
        <p role="status">{ARCHIVED_CHATS_TEXT.loading}</p>
      )}
      {archived.isError && (
        <div role="alert">
          <p className="text-sm text-destructive">{errorMessage(archived.error)}</p>
          <Button
            variant="outline"
            disabled={archived.isFetching}
            onClick={() => void archived.refetch()}
          >
            <RotateCcw />
            Retry
          </Button>
        </div>
      )}
      {branches.isError && (
        <div role="alert">
          <p className="text-sm text-destructive">{errorMessage(branches.error)}</p>
          <Button variant="ghost" onClick={() => void branches.refetch()}>
            <RotateCcw />
            Retry branches
          </Button>
        </div>
      )}
      {restore.error && (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(restore.error)}
        </p>
      )}
    </>
  );
}

/** The empty state of a settled list: no archived chat, or none that matches the filter. */
function ArchivedListEnd({ total, shown }: { total: number; shown: number }) {
  if (total === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">{ARCHIVED_CHATS_TEXT.empty}</p>
    );
  }
  if (shown > 0) return null;
  return (
    <p role="status" className="py-6 text-center text-sm text-muted-foreground">
      {ARCHIVED_CHATS_TEXT.noMatch}
    </p>
  );
}

function ArchivedSideChat({ row }: { row: SideChatRow }) {
  const { parent } = row.sideChat;
  const { copyToClipboard } = useCopyToClipboard({ successMessage: SESSION_LINK_COPIED_MESSAGE });
  const model = useSessionTranscriptSurfaceModel({
    workspaceId: parent.workspaceId,
    links:
      row.sideChat.kind === "workspace_session" ? row.sideChat.record.handoff?.links : undefined,
    isOpen: true,
    target: {
      ...row.identity,
      runtimeProfileId: row.runtimeProfileId,
      sessionScope: { kind: "repository", workspaceId: parent.workspaceId },
    },
  });
  return (
    <div className="flex h-[60vh] min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border py-2 text-sm">
        <ChildRuntimeIcon runtime={row} showProfile />
        <h3 className="min-w-0 flex-1 truncate">{row.title}</h3>
        <span className="text-xs text-muted-foreground">Read-only</span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void copyToClipboard(formatSessionLink(sideChatAddress(row.sideChat)))}
        >
          Copy session link
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <AgentChatSurface model={model} />
      </div>
    </div>
  );
}
