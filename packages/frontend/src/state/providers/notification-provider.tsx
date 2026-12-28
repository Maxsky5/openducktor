import type { NotificationNavigationTarget, WorkspaceRecord } from "@openducktor/contracts";
import {
  type PropsWithChildren,
  type ReactElement,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { buildSessionStartedOccurrence, buildSessionStartErrorOccurrence } from "@openducktor/core";
import {
  createCuelumeNotificationSoundAdapter,
  createSonnerNotificationAdapter,
  installCuelumeGestureUnlock,
} from "@/features/notifications/notification-delivery";
import { createNotificationRuntime } from "@openducktor/frontend-core/notifications/notification-runtime";
import {
  clearCoordinationNotificationFailure,
  clearOsNotificationFailure,
  clearSettingsNotificationFailure,
  clearSoundNotificationFailure,
  createNotificationFailureState,
  type NotificationFailureState,
  recordNotificationFailure,
  selectNotificationFailure,
} from "@openducktor/frontend-core/notifications/notification-failure-state";
import type {
  SessionStartNotificationInput,
  SessionStartNotificationPublisher,
} from "@openducktor/frontend-core/sessions/start/session-start-orchestration";
import { useShellPlatform } from "@/lib/shell-platform";
import { useWorkspaceStateContext } from "../app-state-contexts";
import {
  NotificationContext,
  type NotificationContextValue,
  type NotificationNavigator,
} from "../notifications/notification-context";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";

export function NotificationProvider({ children }: PropsWithChildren): ReactElement {
  const { workspaces } = useWorkspaceStateContext();
  const shellNotifications = useShellPlatform().notifications;
  const host = useHostConnection();
  const [failureState, setFailureState] = useState(createNotificationFailureState);
  const workspacesRef = useRef(workspaces);
  const navigatorRef = useRef<NotificationNavigator>(unavailableNotificationNavigator);
  useEffect(() => {
    workspacesRef.current = workspaces;
  }, [workspaces]);

  const runtime = useMemo(() => {
    const navigate: NotificationNavigator = (target) => navigatorRef.current(target);
    return createNotificationRuntime({
      bridge: shellNotifications,
      publishAction: host.client.notificationPublishAction,
      subscribeStream: host.subscribeNotificationStream,
      navigate,
      inApp: createSonnerNotificationAdapter({ navigate }),
      sound: createCuelumeNotificationSoundAdapter(),
      onObservationHealth: (health) => {
        const id = `notification-observation:${health.scope}:${health.source}`;
        if (health.message === null) {
          toast.dismiss(id);
          return;
        }
        toast.error("Notification observation failed", {
          id,
          description: `${health.scope}: ${health.message}`,
          action: { label: "Reload", onClick: () => window.location.reload() },
        });
      },
      onFailure: (failure) => {
        const osDenied = failure.channel === "os" && failure.osStatus === "denied";
        if (!osDenied) {
          console.error("Notification delivery failed.", {
            channel: failure.channel,
            kind: failure.kind,
            occurrenceId: failure.occurrenceId,
            workspaceId: failure.workspaceId,
          });
        }
        if (failure.channel === "in_app") {
          toast.error("In-app notification failed", {
            description: failure.message,
          });
        }
        // The function only returns the next state.
        // react-doctor-disable-next-line react-doctor/no-side-effect-in-state-updater-function
        setFailureState((state) => recordNotificationFailure(state, failure));
      },
      onCoordinationRecovered: () => setFailureState(clearCoordinationNotificationFailure),
      onPermissionGranted: () => setFailureState(clearDeniedOsNotificationFailure),
      onOsShown: () => setFailureState(clearOsNotificationFailure),
      onSettingsRecovered: () => setFailureState(clearSettingsNotificationFailure),
      onSoundPlayed: () => setFailureState(clearSoundNotificationFailure),
    });
  }, [host, shellNotifications]);

  useEffect(() => runtime.subscribe(), [runtime]);

  useEffect(() => installCuelumeGestureUnlock(), []);

  const sessionStartNotifications = useMemo<SessionStartNotificationPublisher>(() => {
    const resolveWorkspace = (input: SessionStartNotificationInput) => {
      const workspace = workspacesRef.current.find(
        (candidate) => candidate.workspaceId === input.workspaceId,
      );
      if (!workspace) {
        throw new Error("The session start notification workspace is unavailable.");
      }
      return toNotificationWorkspace(workspace);
    };
    return {
      publishSessionStarted(input) {
        runtime.publish(
          buildSessionStartedOccurrence(resolveWorkspace(input), input),
          input.inAppFeedbackHandled,
        );
      },
      async publishSessionError(input, localErrorMessage) {
        return await runtime.publishAndWait(
          buildSessionStartErrorOccurrence(resolveWorkspace(input), input, localErrorMessage),
          localErrorMessage,
          input.inAppFeedbackHandled,
        );
      },
      markInAppFeedbackHandled(errorId) {
        runtime.markInAppFeedbackHandled(errorId);
      },
      reportFailure(cause, input) {
        console.error("Session start notification failed.", {
          cause,
          launchAttemptId: input.launchAttemptId,
          taskId: input.taskId,
          workspaceId: input.workspaceId,
        });
      },
    };
  }, [runtime]);

  const value = useMemo<NotificationContextValue>(
    () => ({
      deliveryFailure: selectNotificationFailure(failureState),
      getCapability: runtime.getCapability,
      requestPermission: runtime.requestPermission,
      openSystemSettings: runtime.openSystemSettings,
      previewCue: runtime.previewCue,
      testInApp: runtime.testInApp,
      testOs: runtime.testOs,
      registerNavigator(navigator: (target: NotificationNavigationTarget) => Promise<void>) {
        navigatorRef.current = navigator;
        return () => {
          if (navigatorRef.current === navigator) {
            navigatorRef.current = unavailableNotificationNavigator;
          }
        };
      },
      sessionStartNotifications,
    }),
    [failureState, runtime, sessionStartNotifications],
  );

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

const toNotificationWorkspace = (workspace: WorkspaceRecord) => ({
  workspaceId: workspace.workspaceId,
  repositoryLabel: workspace.workspaceName,
});

const unavailableNotificationNavigator: NotificationNavigator = async () => {
  toast.error("Notification target unavailable", {
    description: "OpenDucktor could not open this notification target.",
  });
};

/** A granted permission ends a denial. It does not end another OS delivery failure. */
const clearDeniedOsNotificationFailure = (
  state: NotificationFailureState,
): NotificationFailureState =>
  state.os?.osStatus === "denied" ? clearOsNotificationFailure(state) : state;
