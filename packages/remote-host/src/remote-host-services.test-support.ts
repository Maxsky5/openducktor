import { type TaskAssetReadService } from "@openducktor/host";
import { Effect } from "effect";
import { createNotificationStream } from "../../host/src/application/notifications/notification-stream";
import { createTaskEventStream } from "../../host/src/events/task-event-stream";
import { BufferedHostEventBus } from "./host-event-bus";
import type { RemoteHostServices } from "./remote-work-interface";

/** The services of a host with no saved remote access settings, and no task asset. */
export const testRemoteHostServices = () =>
  ({
    hostSettings: {
      readRemoteAccessSettings: () => Effect.succeed({ enabled: false, configuration: null }),
      saveRemoteAccessSettings: () => Effect.void,
    },
    taskEventStream: createTaskEventStream({ reporter: { report: () => {} } }),
    notificationStream: createNotificationStream(),
    taskAssetReadService: {
      read: () => Effect.succeed(null),
      readBatch: () => Effect.succeed({ kind: "missing", assetIds: [] }),
    } satisfies TaskAssetReadService,
    eventBus: new BufferedHostEventBus({ report: () => {} }),
  }) satisfies Partial<RemoteHostServices>;
