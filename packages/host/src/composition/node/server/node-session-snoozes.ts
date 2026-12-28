import { Effect } from "effect";
import { createSessionSnoozeService } from "../../../application/agent-sessions/session-snooze-service";
import type { NotificationService } from "../../../application/notifications/notification-service";
import { openWorkspaceIdsOf } from "../../../application/workspaces/workspace-catalog-model";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import { createLiveSessionPublisher } from "../shared/runtime-lifecycle-publisher";

type SnoozeServiceInput = Parameters<typeof createSessionSnoozeService>[0];

/** The session snoozes of the server, with their notifications and health reports. */
export const createNodeSessionSnoozes = ({
  settingsConfig,
  eventBus,
  notifications,
  ...dependencies
}: Pick<
  SnoozeServiceInput,
  "store" | "tasks" | "workspaceSessions" | "sideChats" | "live" | "checkouts"
> & {
  settingsConfig: Pick<SettingsConfigPort, "readWorkspaceCatalogSnapshot">;
  eventBus: HostEventBusPort | undefined;
  notifications: Pick<NotificationService, "acceptSnoozeEnded" | "stream">;
}) =>
  createSessionSnoozeService({
    ...dependencies,
    listOpenWorkspaceIds: () =>
      settingsConfig.readWorkspaceCatalogSnapshot().pipe(Effect.map(openWorkspaceIdsOf)),
    publish: createLiveSessionPublisher(eventBus),
    notifySnoozeEnded: notifications.acceptSnoozeEnded,
    // Own scopes, so a snooze report never replaces or clears a notification observer report.
    reportHealth: (workspaceId, kind, message) =>
      notifications.stream.publishHealth({
        scope: `${workspaceId}:snooze-${kind}`,
        source: "session",
        message,
      }),
  });
