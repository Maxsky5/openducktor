import { createHash } from "node:crypto";
import { Effect } from "effect";
import { withConfigCommit } from "../../../adapters/config/config-commit";
import {
  createNotificationService,
  type NotificationService,
} from "../../../application/notifications/notification-service";
import { createRunnerCommandRelay } from "../../../interface/runner-link/server/runner-command-relay";
import type { RunnerLinkPort } from "../../../ports/runner-port";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import type { RunnerSettingsReadPort } from "../../../ports/runner-settings-port";
import type { SettingsConfigPort, SettingsConfigView } from "../../../ports/settings-config-port";

export const createNodeNotificationServices = (
  baseSettings: SettingsConfigPort,
  eventBus: HostEventBusPort,
  configCommitted: (config: SettingsConfigView) => Effect.Effect<void>,
) => {
  let service: NotificationService | undefined;
  const observedSettings = withConfigCommit(baseSettings, (config) =>
    configCommitted(config).pipe(
      Effect.andThen(service ? service.configCommitted(config) : Effect.void),
    ),
  );
  const settingsConfig: SettingsConfigPort = {
    ...observedSettings,
    updatePreferences: (change) =>
      observedSettings.updatePreferences(change).pipe(
        Effect.tap((preferences) =>
          service ? service.preferencesCommitted(preferences.notifications) : Effect.void,
        ),
        Effect.uninterruptible,
      ),
  };
  return {
    settingsConfig,
    acceptSubagentWork: (...args: Parameters<NotificationService["acceptSubagentWork"]>) =>
      service?.acceptSubagentWork(...args),
    acceptTask: (...args: Parameters<NotificationService["acceptTask"]>) =>
      service?.acceptTask(...args),
    acceptAutoCloseBlocked: (...args: Parameters<NotificationService["acceptAutoCloseBlocked"]>) =>
      service?.acceptAutoCloseBlocked(...args),
    attach({
      runner,
      ...dependencies
    }: Pick<
      Parameters<typeof createNotificationService>[0],
      "tasks" | "registry" | "live" | "workspaceSessions" | "taskWorkflows" | "readReply"
    > & {
      runner: Pick<RunnerLinkPort, "relayCommand"> & {
        runnerSettings: Pick<RunnerSettingsReadPort, "readValues">;
      };
    }) {
      const relay = createRunnerCommandRelay(runner, ["runner_resources_read"]);
      const notifications = createNotificationService({
        ...dependencies,
        settingsConfig,
        runnerMachines: {
          resources: (runnerId) => relay.runner_resources_read({ runnerId }),
          checkouts: () =>
            runner.runnerSettings
              .readValues()
              .pipe(Effect.map(({ checkouts }) => new Set(checkouts.keys()))),
        },
        boundIdentity: (identity) =>
          identity.length <= 1024
            ? identity
            : `sha256:${createHash("sha256").update(identity).digest("hex")}`,
      });
      service = notifications;
      const unsubscribe = eventBus.subscribe("openducktor://workspace-session-updated", (event) => {
        notifications.acceptWorkspaceSession(event.payload.workspaceId, event.payload.session);
      });
      return {
        ...notifications,
        dispose: () => Effect.sync(unsubscribe).pipe(Effect.andThen(notifications.dispose())),
      };
    },
  };
};
