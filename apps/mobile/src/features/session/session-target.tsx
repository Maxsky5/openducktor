import { type WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import type {
  AgentSessionAssociation,
  AgentSessionScope,
  RuntimeProfileId,
  SideChat,
  WorkspaceRecord,
  WorkspaceSession,
} from "@openducktor/contracts";
import type { RuntimeReadiness } from "@openducktor/frontend-core/lib/use-runtime-readiness";
import type { useRuntimeTranscriptSessionHistory } from "@openducktor/frontend-core/sessions/readonly-transcript/use-runtime-transcript-session-history";
import { LocalImageRunnerContext } from "@openducktor/frontend-core/queries/local-image-runner";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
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
  /** The checkout of the workspace, or null when the workspace has no repository folder. */
  checkout: WorkspaceCheckoutRef | null;
  /** A stable identity object. Pass it to store hooks as it is. */
  identity: AgentSessionIdentity;
  runtimeProfileId?: RuntimeProfileId | undefined;
  handoffSource?: AgentSessionIdentity | undefined;
  sessionKey: string;
  sideChat?: SideChat;
  /** A Read-only Session View shows the transcript and sends no command. */
  readOnly: boolean;
  owner: SessionOwner;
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
// context renders only its readers again, not every view of the screen. The runtime readiness has
// its own context, because most readers of the runtime need nothing else of the interaction.
const SessionRouteContext = createContext<SessionScreenRoute | null>(null);
const SessionRuntimeReadinessContext = createContext<RuntimeReadiness | null>(null);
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
        <SessionInteractionContext value={interaction}>
          <LocalImageRunnerContext value={target.identity.runnerId}>
            {children}
          </LocalImageRunnerContext>
        </SessionInteractionContext>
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

/** The session target alone. Its readers do not render again when the interaction changes. */
export const useSessionTarget = (): SessionTarget => useSessionRoute().target;

/** True when the route asked to scroll to and focus the pending input. */
export const useFocusPendingInput = (): boolean => useSessionRoute().focusPendingInput;

/** The startup attempt ID passed on the session route, or null. */
export const useRouteStartupAttemptId = (): string | null => useSessionRoute().startupAttemptId;
