import { type WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import type {
  AgentSessionAssociation,
  AgentSessionScope,
  RuntimeProfileId,
  SideChat,
  WorkspaceRecord,
  WorkspaceSession,
} from "@openducktor/contracts";
import type { SessionWorktreeIssue } from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import type { RuntimeReadiness } from "@openducktor/frontend-core/lib/use-runtime-readiness";
import type { useRuntimeTranscriptSessionHistory } from "@openducktor/frontend-core/sessions/readonly-transcript/use-runtime-transcript-session-history";
import { LocalImageRunnerContext } from "@openducktor/frontend-core/queries/local-image-runner";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { WorkspaceAccessRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { createContext, type PropsWithChildren, type ReactElement, use, useMemo } from "react";
import type { WorkOwnerParams } from "@/navigation/routes";

/** The task or chat that owns a session. A Subagent session opened alone has no known owner. */
export type SessionOwner =
  | { kind: "task"; taskId: string; role: AgentRole }
  | { kind: "chat"; record: WorkspaceSession }
  | { kind: "none" };

/** The session that the session screen shows. These values change only when the target changes. */
export type SessionTarget = {
  workspace: WorkspaceRecord;
  worktreeUnavailable?: SessionWorktreeIssue;
  /** The workspace on the runner of the session, or null while the runner cannot work for it. */
  checkout: WorkspaceAccessRef | null;
  /** A stable identity object. Pass it to store hooks as it is. */
  identity: AgentSessionIdentity;
  runtimeProfileId?: RuntimeProfileId | undefined;
  handoffSource?: AgentSessionIdentity | undefined;
  sessionKey: string;
  sideChat?: SideChat;
  /** A Read-only Session View shows the transcript and sends no command. */
  readOnly: boolean;
  owner: SessionOwner;
  transferRoot?: SessionOwner;
  sessionAssociation: AgentSessionAssociation;
  /** The scope that pending input replies use, or null for a session without an owner. */
  sessionScope: AgentSessionScope | null;
  /** The owner of the work views of this session, or null when it has none. */
  workOwner: WorkOwnerParams | null;
};

/** Whether the session can take host commands now. */
export type SessionInteraction = {
  /** True while the host connection, the runtime, and the session can take commands. */
  canInteract: boolean;
  /** Why commands cannot run now, or null when they can. Disabled controls show it. */
  blockedReason: string | null;
  runtimeReadiness: RuntimeReadiness;
  /** True when another part of the screen shows `blockedReason`; else the error row shows it. */
  reasonShown: boolean;
  /** True while the session only attaches to its runtime, for a moment on each open. */
  settling: boolean;
  /**
   * True for a chat without a message until its attach ends. A runtime can save nothing for it
   * before that, so the reads of the session wait.
   */
  awaitsReopen: boolean;
};

export type SessionScreenValue = {
  target: SessionTarget;
  interaction: SessionInteraction;
  closing: boolean;
  archive?: ReturnType<typeof useRuntimeTranscriptSessionHistory> | undefined;
  /** The route asked to scroll to and focus the pending input. */
  focusPendingInput: boolean;
  /** The startup attempt passed on the route, or null. */
  startupAttemptId: string | null;
};

type SessionScreenRoute = Pick<
  SessionScreenValue,
  "target" | "focusPendingInput" | "startupAttemptId" | "archive" | "closing"
>;

// The interaction changes while the session prepares and when the connection changes. A separate
// context renders only its readers again, not every view of the screen. The runtime readiness and the
// reopen have their own contexts, because the reads of the session need nothing else of it.
const SessionRouteContext = createContext<SessionScreenRoute | null>(null);
const SessionRuntimeReadinessContext = createContext<RuntimeReadiness | null>(null);
const SessionAwaitsReopenContext = createContext(false);
const SessionInteractionContext = createContext<SessionInteraction | null>(null);

export function SessionScreenProvider({
  target,
  interaction,
  closing,
  archive,
  focusPendingInput,
  startupAttemptId,
  children,
}: PropsWithChildren<SessionScreenValue>): ReactElement {
  const route = useMemo(
    () => ({ target, focusPendingInput, startupAttemptId, archive, closing }),
    [focusPendingInput, startupAttemptId, target, archive, closing],
  );
  return (
    <SessionRouteContext value={route}>
      <SessionRuntimeReadinessContext value={interaction.runtimeReadiness}>
        <SessionAwaitsReopenContext value={interaction.awaitsReopen}>
          <SessionInteractionContext value={interaction}>
            <LocalImageRunnerContext value={target.identity.runnerId}>
              {children}
            </LocalImageRunnerContext>
          </SessionInteractionContext>
        </SessionAwaitsReopenContext>
      </SessionRuntimeReadinessContext>
    </SessionRouteContext>
  );
}

export const useSessionRoute = (): SessionScreenRoute => {
  const value = use(SessionRouteContext);
  if (!value) throw new Error("Session views need the session screen of a session route.");
  return value;
};

/** The session screen state. Read it only inside the session screen. */
export const useSessionScreen = (): SessionScreenValue => {
  const route = useSessionRoute();
  const interaction = use(SessionInteractionContext);
  if (!interaction) throw new Error("Session views need the session screen of a session route.");
  return { ...route, interaction };
};

/** The runtime readiness alone. Its readers do not render again while the session prepares. */
export const useSessionRuntimeReadiness = (): RuntimeReadiness => {
  const readiness = use(SessionRuntimeReadinessContext);
  if (!readiness) throw new Error("Session views need the session screen of a session route.");
  return readiness;
};

/** `awaitsReopen` alone. Only the open of a chat without a message renders its readers again. */
export const useSessionAwaitsReopen = (): boolean => use(SessionAwaitsReopenContext);

/** The session target alone. Its readers do not render again when the interaction changes. */
export const useSessionTarget = (): SessionTarget => useSessionRoute().target;
