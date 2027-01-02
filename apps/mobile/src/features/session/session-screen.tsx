import { BrowserOwner } from "@/rich-content/links/browser-owner";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { UnavailableHistory } from "@/features/runners/unavailable-history";
import type {
  AgentChatRef,
  AgentSessionAssociation,
  WorkspaceRecord,
  WorkspaceSession,
} from "@openducktor/contracts";
import {
  agentSessionIdentityKey,
  handoffNativeSessionOf,
  handoffLinkIdentities,
} from "@openducktor/frontend-core/lib/agent-session-identity";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import { workspaceSessionListQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import { useWorkspaceSessionClosing } from "@openducktor/frontend-core/workspace-sessions/use-archive-workspace-session";
import { AgentStudioWorkspaceScope } from "@openducktor/frontend-core/app-state/providers/agent-studio-state-provider";
import { useSessionWorkspaceChoices } from "@openducktor/frontend-core/workspaces/use-no-project";
import { useSelectedWorkspaceAccess } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import {
  useAgentSessionReadModelStateContext,
  useAgentSessionsContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { agentChatKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useQuery } from "@tanstack/react-query";
import { Stack, useRouter } from "expo-router";
import type { NativeStackNavigationProp } from "expo-router/native-stack";
import {
  StackActions,
  useFocusEffect,
  useNavigation,
  useRoute,
} from "expo-router/react-navigation";
import {
  createContext,
  type PropsWithChildren,
  type ReactElement,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { Platform } from "react-native";
import { runAfterTransition } from "@/navigation/after-transition";
import { ScreenSettledProvider } from "@/navigation/screen-settled";
import { InlineStackHeader } from "@/navigation/inline-stack-header";
import { switchedSessionParams } from "@/navigation/routes";
import {
  projectAcceptedWorkspaceChat,
  subscribeHandoffCommit,
} from "@openducktor/frontend-core/sessions/send/runtime-handoff";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { findChatRecord } from "@/features/work-owner/work-owner-model";
import { useTaskSessionWorktree } from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import { useScreenInView } from "@/navigation/use-screen-in-view";
import { useRepoTask } from "@/features/work-owner/use-repo-task";
import type { RawRouteParams } from "@/navigation/route-params";
import { Screen } from "@/ui/screen";
import { EmptyState, ErrorState } from "@/ui/states";
import {
  resolveSessionOwner,
  type SessionOwnerResolution,
  type WorkOwnerSource,
  workOwnerParamsFor,
} from "./session-owner-model";
import { RouteSessionTitle } from "./header/session-header-title";
import {
  readSessionRoute,
  readSessionRouteTitle,
  sessionRouteReplacesDraft,
  type SessionRoute,
} from "./session-route";
import type { SessionOwner, SessionTarget } from "./session-target";
import { SessionInteractionProvider } from "./session-interaction-provider";
import { useSessionMove } from "./use-session-move";
import { SessionView } from "./session-view";
import { PendingTranscriptSkeleton } from "./transcript/transcript-skeleton";
import {
  type SessionHandoffOwner,
  useSessionHandoffEditability,
} from "@openducktor/frontend-core/sessions/send/use-session-handoff-editability";
import {
  shallowEqual,
  useSessionSelector,
} from "@openducktor/frontend-core/sessions/use-session-selector";

const SESSION_TITLE = "Session";

const RouteTitleContext = createContext(readSessionRouteTitle({}));

/** The session screen without its session, such as while it loads. It keeps the title of the row. */
function SessionStateScreen({ children }: PropsWithChildren): ReactElement {
  const { title, task } = use(RouteTitleContext);
  if (Platform.OS !== "android") {
    return (
      <Screen>
        <Stack.Screen options={{ title: SESSION_TITLE }} />
        {children}
      </Screen>
    );
  }
  return (
    <Screen inlineHeader>
      <InlineStackHeader title={<RouteSessionTitle title={title || SESSION_TITLE} task={task} />} />
      {children}
    </Screen>
  );
}

/**
 * A session that takes the place of its draft shows without a slide. Back must slide as usual, so
 * the route drops that param once the session shows.
 */
function useSlideOnBack(replacesDraft: boolean): void {
  const router = useRouter();
  const navigation = useNavigation<NativeStackNavigationProp<ReactNavigation.RootParamList>>();
  useEffect(() => {
    if (!replacesDraft) return;
    return runAfterTransition(navigation, () => router.setParams({ replacesDraft: undefined }));
  }, [navigation, replacesDraft, router]);
}

/** The session route: a task session or chat, or a Subagent session in a Read-only View. */
export function SessionScreen({ params }: { params: RawRouteParams }): ReactElement {
  // The push of a preloaded screen gives it new params with the same values. The route stays the
  // same object, so that push renders no transcript row again. `replacesDraft` sets only the
  // screen transition.
  const paramsKey = JSON.stringify({ ...params, replacesDraft: undefined });
  const { parsed, routeTitle } = useMemo(() => {
    const values: RawRouteParams = JSON.parse(paramsKey);
    return {
      parsed: readSessionRoute(values),
      routeTitle: readSessionRouteTitle({ params: values }),
    };
  }, [paramsKey]);
  useSlideOnBack(sessionRouteReplacesDraft({ params }));
  return (
    <RouteTitleContext value={routeTitle}>
      <ScreenSettledProvider>
        {parsed.ok ? (
          <SessionWorkspaceGate route={parsed.route} />
        ) : (
          <SessionStateScreen>
            <EmptyState icon="link-off" title="Incomplete Link" message={parsed.message} />
          </SessionStateScreen>
        )}
      </ScreenSettledProvider>
    </RouteTitleContext>
  );
}

/**
 * The screen reads the sessions of its own workspace from its first frame, before the app selects
 * that workspace. The selection follows the route while the screen has focus, as desktop opens a
 * session in its workspace. It renders the hidden tabs, so it waits for the end of the slide.
 */
function SessionWorkspaceGate({ route }: { route: SessionRoute }): ReactElement {
  const { workspaces, selectedWorkspace, selectWorkspace, isLoading, error, refreshWorkspaces } =
    useMobileWorkspaces();
  const { workspaceId } = route;
  // The first session of No project can open before the app reads its workspace from the host.
  const workspace =
    useSessionWorkspaceChoices(workspaces).find((entry) => entry.workspaceId === workspaceId) ??
    null;
  const workspaceOpen = workspaces.some((entry) => entry.workspaceId === workspaceId);
  const navigation = useNavigation<NativeStackNavigationProp<ReactNavigation.RootParamList>>();
  useFocusEffect(
    useCallback(() => {
      if (!workspaceOpen || selectedWorkspace?.workspaceId === workspaceId) return;
      return runAfterTransition(navigation, () => selectWorkspace(workspaceId));
    }, [navigation, selectWorkspace, selectedWorkspace?.workspaceId, workspaceId, workspaceOpen]),
  );
  if (!workspace) {
    return (
      <SessionStateScreen>
        {isLoading ? <PendingTranscriptSkeleton label="Loading workspaces" /> : null}
        {!isLoading && error ? (
          <ErrorState title="Workspaces did not load" message={error} onRetry={refreshWorkspaces} />
        ) : null}
        {!isLoading && !error ? (
          <EmptyState
            icon="folder-x"
            title="Workspace Not Open"
            message="The host does not have this workspace open now. Open it in the desktop or web app, then open the session again."
          />
        ) : null}
      </SessionStateScreen>
    );
  }
  return (
    <AgentStudioWorkspaceScope workspaceId={workspace.workspaceId}>
      <SessionTargetResolver route={route} workspace={workspace} />
    </AgentStudioWorkspaceScope>
  );
}

const selectAssociation = (session: AgentSessionState | null): AgentSessionAssociation | null =>
  session?.sessionAssociation ?? null;

const toRecordsRead = (query: {
  data: Parameters<typeof resolveSessionOwner>[0]["activeChats"]["data"];
  error: Error | null;
  isPending: boolean;
  fetchStatus: "fetching" | "paused" | "idle";
}) => ({
  data: query.data,
  error: query.error ? errorMessage(query.error) : null,
  // A disabled query is pending without a fetch; it holds no answer.
  isPending: query.isPending && query.fetchStatus !== "idle",
});

/**
 * Finds the owner of the session: its task, its chat in the active or archived chats, or none.
 * The archived chats load only when the active chats do not hold the session.
 */
const useSessionOwnerResolution = ({
  identity,
  readOnly,
  workspaceId,
}: {
  identity: SessionTarget["identity"];
  readOnly: boolean;
  workspaceId: string;
}) => {
  const association = useSessionSelector(identity, selectAssociation, shallowEqual);
  const readModel = useAgentSessionReadModelStateContext(identity.runnerId);
  const lookUpChats = !readOnly && association?.kind !== "workflow";
  const activeChats = useQuery({
    ...workspaceSessionListQueryOptions(workspaceId, false),
    enabled: lookUpChats,
  });
  const activeRead = toRecordsRead(activeChats);
  const inActive = findChatRecord(activeRead.data, identity) !== null;
  const archivedChats = useQuery({
    ...workspaceSessionListQueryOptions(workspaceId, true),
    enabled: lookUpChats && activeChats.isSuccess && !inActive,
  });
  const resolution = resolveSessionOwner({
    identity,
    workspaceId,
    readOnly,
    association,
    readModelLoadState: readModel.sessionReadModelLoadState,
    activeChats: activeRead,
    archivedChats: toRecordsRead(archivedChats),
  });
  const { refetch: refetchActive } = activeChats;
  const { refetch: refetchArchived } = archivedChats;
  const { reloadSessionReadModel } = readModel;
  const retry = useCallback(() => {
    void refetchActive();
    void refetchArchived();
    reloadSessionReadModel();
  }, [refetchActive, refetchArchived, reloadSessionReadModel]);
  return { resolution, retry };
};

/**
 * The work owner of a resolved session. The chat record changes on each message and on idle, so
 * the work owner reads only the stable fields of the owner. A new work owner would render every
 * transcript row again.
 */
const useResolvedWorkOwner = (
  owner: SessionOwner | null,
  workspaceId: string,
  identity: SessionTarget["identity"],
) => {
  const ownerKind = owner?.kind ?? null;
  const ownerTaskId = owner?.kind === "task" ? owner.taskId : null;
  return useMemo(() => {
    if (ownerKind === null) return null;
    const source: WorkOwnerSource =
      ownerTaskId === null
        ? { kind: ownerKind === "chat" ? "chat" : "none" }
        : { kind: "task", taskId: ownerTaskId };
    return workOwnerParamsFor(workspaceId, source, identity);
  }, [identity, ownerKind, ownerTaskId, workspaceId]);
};

function useChatClosing(workspaceId: string, chat: WorkspaceSession | null): boolean {
  const navigation = useNavigation();
  const chatId = chat?.id ?? null;
  const archivedAt = chat?.archivedAt ?? null;
  const lastActiveChat = useRef<{ workspaceId: string; chatId: string } | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!chatId) return;
      if (archivedAt === null) {
        lastActiveChat.current = { workspaceId, chatId };
      } else if (
        lastActiveChat.current?.workspaceId === workspaceId &&
        lastActiveChat.current.chatId === chatId
      ) {
        lastActiveChat.current = null;
        navigation.dispatchSync(StackActions.popTo("(tabs)", { screen: "(sessions)" }));
      }
    }, [archivedAt, chatId, navigation, workspaceId]),
  );
  return useWorkspaceSessionClosing(workspaceId, archivedAt === null ? chatId : null);
}

function useSessionHandoff(
  workspaceId: string,
  owner: SessionOwner | null,
  identity: SessionTarget["identity"],
  followsHandoff: boolean,
) {
  const router = useRouter();
  const connection = useClientConnection();
  const sessions = useAgentSessionsContext();
  const { isPreloaded } = useRoute();
  const handoffOwner = useMemo<SessionHandoffOwner | null>(
    () => (owner && owner.kind !== "none" ? { workspaceId, ...owner } : null),
    [workspaceId, owner],
  );
  const handoff = useSessionHandoffEditability(handoffOwner, identity, followsHandoff);
  useEffect(() => {
    if (!followsHandoff || isPreloaded) return;
    return subscribeHandoffCommit(connection, sessions, workspaceId, identity, (link) =>
      router.setParams(switchedSessionParams(workspaceId, handoffLinkIdentities(link).to)),
    );
  }, [connection, followsHandoff, identity, isPreloaded, router, sessions, workspaceId]);
  return handoff;
}

const parentChat = (
  workspaceId: string,
  owner: SessionOwner | null,
  taskChat: AgentChatRef | null | undefined,
): AgentChatRef | null =>
  owner?.kind === "chat"
    ? { workspaceId, kind: "workspace_session", sessionId: owner.record.id }
    : (taskChat ?? null);

/**
 * The records of a task load after the session shows. Until then, the session itself is the first
 * of its chat, so the key stays the same and the screen does not mount again.
 */
const unloadedTaskChat = (
  workspaceId: string,
  owner: SessionOwner | null,
  identity: SessionTarget["identity"],
): AgentChatRef | null =>
  owner?.kind === "task"
    ? {
        workspaceId,
        kind: "task_session",
        taskId: owner.taskId,
        role: owner.role,
        first: handoffNativeSessionOf(identity),
      }
    : null;

function useOwnerTask(
  workspace: WorkspaceRecord,
  sessionDirectory: string,
  owner: SessionOwner | null,
  readOnly: boolean,
  runnerReady: boolean,
) {
  const taskId = owner?.kind === "task" ? owner.taskId : null;
  const { task, isPending } = useRepoTask(workspace, taskId);
  const inView = useScreenInView();
  const issue = useTaskSessionWorktree(
    workspace.workspaceId,
    readOnly ? null : task,
    inView && runnerReady,
    sessionDirectory,
  );
  return {
    task,
    worktreeUnavailable: taskId && !readOnly && isPending ? ("checking" as const) : issue,
  };
}

function SessionTargetResolver({
  route,
  workspace,
}: {
  route: SessionRoute;
  workspace: WorkspaceRecord;
}): ReactElement {
  const identity = useStableAgentSessionIdentity(route.identity);
  if (!identity) throw new Error("The session route always names a session identity.");
  const { readOnly, transcriptScope } = route;
  const runner = useRunnerSelection(workspace, identity);
  const checkout = useSelectedWorkspaceAccess(workspace, runner);
  const { resolution, retry } = useSessionOwnerResolution({
    identity,
    readOnly,
    workspaceId: workspace.workspaceId,
  });
  const owner = resolution.status === "ready" ? resolution.owner : null;
  useSessionMove(workspace.workspaceId, identity, owner);
  const workOwner = useResolvedWorkOwner(owner, workspace.workspaceId, identity);
  const closing = useChatClosing(
    workspace.workspaceId,
    !readOnly && owner?.kind === "chat" ? owner.record : null,
  );
  const { handoff, taskHandoff, acceptedLink, isReadOnlyByHandoff } = useSessionHandoff(
    workspace.workspaceId,
    owner,
    identity,
    !readOnly && !route.pinSession,
  );
  const { acceptedModel } = handoff;
  const acceptedIdentities = useMemo(
    () => (acceptedLink ? handoffLinkIdentities(acceptedLink) : null),
    [acceptedLink],
  );
  const displayIdentity = acceptedIdentities?.to ?? identity;
  const sessionProfileId = useSessionSelector(
    displayIdentity,
    (session: AgentSessionState | null) => session?.runtimeProfileId,
    Object.is,
  );

  const sessionReadOnly = readOnly || isReadOnlyByHandoff;
  const { task, worktreeUnavailable } = useOwnerTask(
    workspace,
    displayIdentity.workingDirectory,
    owner,
    sessionReadOnly,
    runner.ready,
  );
  const target = useMemo<SessionTarget | null>(() => {
    if (resolution.status !== "ready") return null;
    const ownerRecord =
      resolution.owner.kind === "chat"
        ? {
            ...resolution.owner,
            record: projectAcceptedWorkspaceChat(
              resolution.owner.record,
              acceptedLink,
              acceptedModel,
            ),
          }
        : resolution.owner;
    const runtimeProfileId =
      acceptedLink?.to.runtimeProfileId ??
      (ownerRecord.kind === "chat" ? ownerRecord.record.runtimeProfileId : undefined) ??
      sessionProfileId;
    return {
      workspace,
      checkout,
      worktreeUnavailable,
      identity: displayIdentity,
      runtimeProfileId,
      sessionKey: agentSessionIdentityKey(displayIdentity),
      readOnly: sessionReadOnly,
      owner: ownerRecord,
      handoffSource: acceptedIdentities?.from,
      sessionAssociation: resolution.sessionAssociation,
      sessionScope: transcriptScope ?? resolution.sessionScope,
      workOwner,
    };
  }, [
    acceptedIdentities,
    acceptedLink,
    acceptedModel,
    checkout,
    displayIdentity,
    sessionReadOnly,
    resolution,
    sessionProfileId,
    transcriptScope,
    worktreeUnavailable,
    workOwner,
    workspace,
  ]);

  if (!target) return <SessionResolutionState resolution={resolution} onRetry={retry} />;
  const parent = parentChat(workspace.workspaceId, owner, taskHandoff?.chat);
  if (runner.isPending)
    return (
      <SessionStateScreen>
        <PendingTranscriptSkeleton label="Loading runner" />
      </SessionStateScreen>
    );
  if (runner.reason)
    return (
      <UnavailableHistory
        target={target}
        title={task?.title ?? null}
        runner={runner}
        parent={parent}
      />
    );
  const chatKey = parent ?? unloadedTaskChat(workspace.workspaceId, owner, identity);
  return (
    <SessionInteractionProvider
      key={chatKey ? agentChatKey(chatKey) : target.sessionKey}
      target={target}
      closing={closing}
      focusPendingInput={route.focusPendingInput}
      startupAttemptId={route.startupAttemptId}
    >
      <BrowserOwner value={target.workOwner}>
        <SessionView parent={parent} task={task} routeSideChatId={route.sideChatId} />
      </BrowserOwner>
    </SessionInteractionProvider>
  );
}

/** The session screen while the owner of the session loads, or after its read failed. */
function SessionResolutionState({
  resolution,
  onRetry,
}: {
  resolution: SessionOwnerResolution;
  onRetry: () => void;
}): ReactElement {
  return (
    <SessionStateScreen>
      {resolution.status === "error" ? (
        <ErrorState
          title={resolution.title}
          message={resolution.message}
          onRetry={resolution.canRetry ? onRetry : undefined}
        />
      ) : (
        <PendingTranscriptSkeleton
          label={resolution.status === "loading" ? resolution.label : "Loading"}
        />
      )}
    </SessionStateScreen>
  );
}
