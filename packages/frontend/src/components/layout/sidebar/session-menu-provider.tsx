import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import type {
  AgentChatRef,
  WorkspaceSession,
  WorkspaceSessionArchiveInput,
} from "@openducktor/contracts";
import type { WorkspaceSessionDraftLifecycle } from "@openducktor/frontend-core/drafts/new-workspace-session-draft-store";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { useWorkspacePreviewTransitionGuard } from "@/components/layout/workspace-preview-transition-guard";
import { DiscardWorkspaceSessionDraftDialog } from "@/components/features/workspace-sessions/discard-workspace-session-draft-dialog";
import { useDialogPresence } from "@/components/ui/dialog";
import {
  buildSessionNavigationHref,
  buildSessionsPageHref,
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
import { readFallbackWorkspaceSessionId } from "@openducktor/frontend-core/queries/workspace-sessions";
import type { SessionNavigationWorkspace } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { agentChatKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { SessionSnoozeDialog } from "./session-snooze-dialog";

type SessionMenuTarget =
  | {
      action: "rename" | "archive";
      workspace: SessionNavigationWorkspace;
      record: WorkspaceSession;
      onCloseAutoFocus: (event: Event) => void;
    }
  | {
      action: "discard_draft";
      workspace: SessionNavigationWorkspace;
      draftId: string;
      lifecycle: WorkspaceSessionDraftLifecycle;
      isStarting: boolean;
      onCloseAutoFocus: (event: Event) => void;
    }
  | {
      action: "snooze_custom";
      chat: AgentChatRef;
      /** The title of the session, which the dialog names. */
      title: string;
      onCloseAutoFocus: (event: Event) => void;
    };

type SnoozeCustomRequest = Omit<Extract<SessionMenuTarget, { action: "snooze_custom" }>, "action">;

type DiscardDraftRequest = {
  workspace: SessionNavigationWorkspace;
  draftId: string;
  lifecycle: WorkspaceSessionDraftLifecycle;
  isStarting: boolean;
  onCloseAutoFocus: (event: Event) => void;
};

type SessionMenuActions = {
  requestDialog: (target: Extract<SessionMenuTarget, { action: "rename" | "archive" }>) => void;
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

function workspaceFallbackHref(
  queryClient: QueryClient,
  workspaceId: string,
  excludeSessionId?: string,
): string {
  const nextSessionId = readFallbackWorkspaceSessionId(queryClient, workspaceId, excludeSessionId);
  return nextSessionId
    ? buildSessionNavigationHref({
        kind: "workspace_session",
        workspaceId,
        sessionId: nextSessionId,
      })
    : buildSessionsPageHref(workspaceId, "workspace");
}

/** Dialogs outlive a row moving between sections or leaving the sidebar after an archive. */
export function SessionMenuProvider({ children }: { children: ReactNode }): ReactElement {
  const connection = useClientConnection();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const routeRef = useRef({ pathname: location.pathname, params });
  useLayoutEffect(() => {
    routeRef.current = { pathname: location.pathname, params };
  }, [location.pathname, params]);
  const [dialog, setDialog] = useState<(SessionMenuTarget & { open: boolean }) | null>(null);
  const mounted = useDialogPresence(dialog?.open === true);
  const request = useCallback(
    (target: Extract<SessionMenuTarget, { action: "rename" | "archive" }>) =>
      setDialog({ ...target, open: true }),
    [],
  );
  const discardNow = useCallback(
    (workspaceId: string, draftId: string) => {
      const { pathname, params: currentParams } = routeRef.current;
      const isViewingDraft = matchesWorkspaceSessionRoute(
        pathname,
        currentParams,
        workspaceId,
        WORKSPACE_SESSION_QUERY_KEYS.draft,
        draftId,
      );
      if (!connection.drafts.newWorkspaceSessions.discard(draftId)) return;
      if (isViewingDraft) {
        void navigate(workspaceFallbackHref(queryClient, workspaceId), { replace: true });
      }
    },
    [connection.drafts.newWorkspaceSessions, navigate, queryClient],
  );
  const requestDiscardDraft = useCallback(
    (target: DiscardDraftRequest) => {
      if (target.isStarting || connection.drafts.newWorkspaceSessions.isStarting(target.draftId)) {
        return;
      }
      if (target.lifecycle === "untouched") {
        discardNow(target.workspace.workspaceId, target.draftId);
        return;
      }
      setDialog({ action: "discard_draft", ...target, open: true });
    },
    [connection.drafts.newWorkspaceSessions, discardNow],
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
      {children}
      {mounted && dialog && (
        <SessionMenuDialogs
          key={dialogKey}
          dialog={dialog}
          onClose={close}
          onConfirmDiscardDraft={discardNow}
        />
      )}
    </SessionMenuContext>
  );
}

const sessionMenuDialogKey = (dialog: SessionMenuTarget): string => {
  if (dialog.action === "snooze_custom") return `${dialog.action}:${agentChatKey(dialog.chat)}`;
  if (dialog.action === "discard_draft")
    return `${dialog.action}:${dialog.workspace.workspaceId}:${dialog.draftId}`;
  return `${dialog.action}:${dialog.workspace.workspaceId}:${dialog.record.id}`;
};

export const useSessionMenu = (): SessionMenuActions =>
  useRequiredContext(SessionMenuContext, "useSessionMenu");

function SessionMenuDialogs({
  dialog,
  onClose,
  onConfirmDiscardDraft,
}: {
  dialog: SessionMenuTarget & { open: boolean };
  onClose: () => void;
  onConfirmDiscardDraft: (workspaceId: string, draftId: string) => void;
}): ReactElement {
  if (dialog.action === "discard_draft") {
    return (
      <DiscardWorkspaceSessionDraftDialog
        open={dialog.open}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        onConfirm={() => onConfirmDiscardDraft(dialog.workspace.workspaceId, dialog.draftId)}
        onCloseAutoFocus={dialog.onCloseAutoFocus}
      />
    );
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

function SavedSessionMenuDialogs({
  dialog,
  onClose,
}: {
  dialog: Extract<SessionMenuTarget, { action: "rename" | "archive" }> & { open: boolean };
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

  const beginArchive = (
    removeWorktree: boolean,
    worktreeConfirmation?: WorkspaceSessionArchiveInput["worktreeConfirmation"],
  ) => {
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
      onClose();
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
      onCloseAutoFocus={dialog.onCloseAutoFocus}
    />
  );
}
