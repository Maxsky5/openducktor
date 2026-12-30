import { RunnerTransferDialog } from "@/components/features/runners/runner-transfer-dialog";
import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import type {
  AgentChatRef,
  WorkspaceSession,
  WorkspaceSessionArchiveInput,
} from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { useMutation } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { useLocation, useSearchParams } from "react-router";
import { useWorkspacePreviewTransitionGuard } from "@/components/layout/workspace-preview-transition-guard";
import { DiscardWorkspaceSessionDraftDialog } from "@/components/features/workspace-sessions/discard-workspace-session-draft-dialog";
import { endSessionDraft } from "@/features/session-drafts/end-session-draft";
import {
  describeDraftLosses,
  losesDraftWork,
  readSessionDraftLosses,
  type SessionDraftLosses,
} from "@/features/session-drafts/session-draft-losses";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useDialogPresence } from "@/components/ui/dialog";
import {
  SESSIONS_PATH,
  SESSIONS_QUERY_KEYS,
  WORKSPACE_SESSION_QUERY_KEYS,
} from "@/features/session-navigation/sessions-route";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { SESSION_LINK_COPIED_MESSAGE } from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";
import { WorkspaceSessionArchiveDialog } from "@/pages/workspace-sessions/workspace-session-archive-dialog";
import { WorkspaceSessionRenameDialog } from "@/pages/workspace-sessions/workspace-session-rename-dialog";
import { useRequiredContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useArchiveWorkspaceSession } from "@openducktor/frontend-core/workspace-sessions/use-archive-workspace-session";
import type { SessionNavigationWorkspace } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { agentChatKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { SessionSnoozeDialog } from "./session-snooze-dialog";

type SavedSessionDialogRequest = {
  workspace: SessionNavigationWorkspace;
  record: WorkspaceSession;
} & (
  | { action: "archive"; source: "row"; onCancelAutoFocus: (event: Event) => void }
  | { action: "rename" | "archive"; source?: never; onCloseAutoFocus: (event: Event) => void }
);

type SessionMenuTarget =
  | SavedSessionDialogRequest
  | {
      action: "discard_draft";
      workspaceId: string;
      draftId: string;
      losses: SessionDraftLosses;
      onCloseAutoFocus?: ((event: Event) => void) | undefined;
    }
  | {
      action: "snooze_custom";
      chat: AgentChatRef;
      /** The title of the session, which the dialog names. */
      title: string;
      onCloseAutoFocus: (event: Event) => void;
    };

type SnoozeCustomRequest = Omit<Extract<SessionMenuTarget, { action: "snooze_custom" }>, "action">;

type DiscardDraftRequest = Omit<
  Extract<SessionMenuTarget, { action: "discard_draft" }>,
  "action" | "losses"
>;

type SessionMenuActions = {
  requestDialog: (target: SavedSessionDialogRequest) => void;
  /** Discards a session draft. It asks first when the user would lose work. */
  requestDiscardDraft: (target: DiscardDraftRequest) => void;
  /** Opens the Custom snooze dialog of a saved session. */
  requestSnoozeCustom: (target: SnoozeCustomRequest) => void;
  copyToClipboard: (value: string) => Promise<boolean>;
  /** Copies a session link and shows "Session link copied". */
  copySessionLink: (link: string) => Promise<boolean>;
};

const SessionMenuContext = createContext<SessionMenuActions | null>(null);

function matchesWorkspaceSessionRoute(
  pathname: string,
  params: URLSearchParams,
  workspaceId: string,
  key: string,
  value: string,
): boolean {
  return (
    pathname === SESSIONS_PATH &&
    params.get(SESSIONS_QUERY_KEYS.kind) === "workspace" &&
    params.get(SESSIONS_QUERY_KEYS.workspace) === workspaceId &&
    params.get(key) === value
  );
}

/** Dialogs outlive a row moving between sections or leaving the sidebar after an archive. */
export function SessionMenuProvider({ children }: { children: ReactNode }): ReactElement {
  const connection = useClientConnection();
  const [dialog, setDialog] = useState<(SessionMenuTarget & { open: boolean }) | null>(null);
  const mounted = useDialogPresence(dialog?.open === true);
  const request = useCallback(
    (target: SavedSessionDialogRequest) => setDialog({ ...target, open: true }),
    [],
  );
  const requestDiscardDraft = useCallback(
    (target: DiscardDraftRequest): void => {
      const { workspaceId, draftId } = target;
      const draft = { workspaceId, sessionId: draftId };
      const drafts = connection.drafts.newWorkspaceSessions;
      const discard = async () => {
        if (drafts.isStarting(draftId)) return;
        const losses = await readSessionDraftLosses(connection, draft);
        // The user can send the message during the check.
        if (drafts.isStarting(draftId)) return;
        if (losesDraftWork(losses))
          setDialog({ action: "discard_draft", ...target, losses, open: true });
        // The page of the draft leaves its address by itself, so a discard needs no navigation.
        else await endSessionDraft(connection, draft);
      };
      void discard().catch((cause: unknown) =>
        connection.feedback.show("error", "Could not discard the draft", {
          description: errorMessage(cause),
        }),
      );
    },
    [connection],
  );
  const requestSnoozeCustom = useCallback(
    (target: SnoozeCustomRequest) => setDialog({ action: "snooze_custom", ...target, open: true }),
    [],
  );
  const close = () => setDialog((current) => current && { ...current, open: false });
  const { copyToClipboard } = useCopyToClipboard();
  const { copyToClipboard: copySessionLink } = useCopyToClipboard({
    successMessage: SESSION_LINK_COPIED_MESSAGE,
  });
  const actions = useMemo(
    () => ({
      requestDialog: request,
      requestDiscardDraft,
      requestSnoozeCustom,
      copyToClipboard,
      copySessionLink,
    }),
    [request, requestDiscardDraft, requestSnoozeCustom, copyToClipboard, copySessionLink],
  );
  const dialogKey = dialog ? sessionMenuDialogKey(dialog) : "";
  return (
    <SessionMenuContext value={actions}>
      <RunnerTransferDialog />
      {children}
      {mounted && dialog && <SessionMenuDialogs key={dialogKey} dialog={dialog} onClose={close} />}
    </SessionMenuContext>
  );
}

const sessionMenuDialogKey = (dialog: SessionMenuTarget): string => {
  if (dialog.action === "snooze_custom") return `${dialog.action}:${agentChatKey(dialog.chat)}`;
  if (dialog.action === "discard_draft")
    return `${dialog.action}:${dialog.workspaceId}:${dialog.draftId}`;
  return `${dialog.action}:${dialog.workspace.workspaceId}:${dialog.record.id}`;
};

export const useSessionMenu = (): SessionMenuActions =>
  useRequiredContext(SessionMenuContext, "useSessionMenu");

function SessionMenuDialogs({
  dialog,
  onClose,
}: {
  dialog: SessionMenuTarget & { open: boolean };
  onClose: () => void;
}): ReactElement {
  if (dialog.action === "discard_draft") {
    return <DiscardDraftDialog dialog={dialog} onClose={onClose} />;
  }
  if (dialog.action === "snooze_custom") {
    return (
      <SessionSnoozeDialog
        open={dialog.open}
        chat={dialog.chat}
        title={dialog.title}
        onClose={onClose}
        onCloseAutoFocus={dialog.onCloseAutoFocus}
      />
    );
  }
  return <SavedSessionMenuDialogs dialog={dialog} onClose={onClose} />;
}

/** The discard question. It stays open until the terminals and the web pages of the draft closed. */
function DiscardDraftDialog({
  dialog,
  onClose,
}: {
  dialog: Extract<SessionMenuTarget, { action: "discard_draft" }> & { open: boolean };
  onClose: () => void;
}): ReactElement {
  const connection = useClientConnection();
  const { workspaceId, draftId } = dialog;
  // The draft store publishes the removal. No query holds a draft.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const discard = useMutation({
    mutationFn: () => endSessionDraft(connection, { workspaceId, sessionId: draftId }),
    onSuccess: onClose,
  });
  return (
    <DiscardWorkspaceSessionDraftDialog
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      description={describeDraftLosses(dialog.losses)}
      isDiscarding={discard.isPending}
      error={discard.isError ? errorMessage(discard.error) : null}
      onConfirm={() => discard.mutate()}
      onCloseAutoFocus={dialog.onCloseAutoFocus}
    />
  );
}

function SavedSessionMenuDialogs({
  dialog,
  onClose,
}: {
  dialog: SavedSessionDialogRequest & { open: boolean };
  onClose: () => void;
}): ReactElement {
  const { record, workspace } = dialog;
  const location = useLocation();
  const [params] = useSearchParams();
  const isSelected = matchesWorkspaceSessionRoute(
    location.pathname,
    params,
    workspace.workspaceId,
    WORKSPACE_SESSION_QUERY_KEYS.session,
    record.id,
  );
  const { run: guardTransition } = useWorkspacePreviewTransitionGuard();
  const archive = useArchiveWorkspaceSession(workspace.workspaceId, record.id);
  const confirmed = useRef(false);

  if (dialog.action === "rename") {
    return (
      <WorkspaceSessionRenameDialog
        open={dialog.open}
        workspaceId={workspace.workspaceId}
        record={record}
        onClose={onClose}
        onCloseAutoFocus={dialog.onCloseAutoFocus}
      />
    );
  }

  const fromRow = dialog.source === "row";
  const beginArchive = (
    removeWorktree: boolean,
    worktreeConfirmation?: WorkspaceSessionArchiveInput["worktreeConfirmation"],
  ) => {
    // A row hands the request to the guard before it can wait for file saves.
    if (fromRow) {
      confirmed.current = true;
      onClose();
    }
    const apply = (archiveDrafts?: readonly ArchiveFileDraft[]) => {
      const archived = archive.submit(
        {
          workspaceId: workspace.workspaceId,
          runnerId: record.runnerId,
          sessionId: record.id,
          confirmStop: true,
          removeWorktree,
          worktreeConfirmation,
        },
        { workspaceLabel: workspace.workspaceName, targetLabel: workspaceSessionTitle(record) },
        archiveDrafts,
      );
      if (!fromRow) onClose();
      return archived;
    };
    if (isSelected)
      guardTransition(apply, undefined, { waitForSuccess: true, kind: "archive_chat" });
    else void apply();
  };
  return (
    <WorkspaceSessionArchiveDialog
      open={dialog.open}
      workspaceId={workspace.workspaceId}
      record={record}
      isArchiving={archive.isPending}
      onArchive={beginArchive}
      onClose={onClose}
      onCloseAutoFocus={
        fromRow
          ? (event) => {
              if (confirmed.current) event.preventDefault();
              else dialog.onCancelAutoFocus(event);
            }
          : dialog.onCloseAutoFocus
      }
    />
  );
}
