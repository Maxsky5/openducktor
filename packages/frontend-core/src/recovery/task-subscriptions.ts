import type { TaskEventCursor, TaskEventStreamFrame } from "@openducktor/contracts";
import {
  type RemoteHostClient,
  type RemoteTaskSubscription,
  waitWithAbort,
} from "@openducktor/host-client/remote";
import type { HostConnection, TaskStreamSubscription } from "../connection/host-connection";
type TaskOwner = {
  abort: AbortController;
  cursor: TaskEventCursor | null;
  replay: boolean;
  handle: RemoteTaskSubscription | null;
  active: boolean;
  opening: Promise<RemoteTaskSubscription> | null;
  onFrame(frame: TaskEventStreamFrame): void;
  onDisconnect: (() => void) | undefined;
};
export type RemoteTaskSubscriptions = {
  subscribeTaskStream: HostConnection["subscribeTaskStream"];
  /** True only when the same owners applied a contiguous replay from acknowledged cursors. */
  synchronize(): Promise<boolean>;
  invalidate(): void;
};
export const createRemoteTaskSubscriptions = (
  remote: RemoteHostClient,
): RemoteTaskSubscriptions => {
  const tasks = new Set<TaskOwner>();
  const open = (owner: TaskOwner): Promise<RemoteTaskSubscription> => {
    if (owner.handle) return Promise.resolve(owner.handle);
    if (owner.opening) return owner.opening;
    owner.replay = owner.cursor !== null;
    owner.opening = remote
      .subscribeTaskStream(
        { cursor: owner.cursor },
        (frame) => {
          if (frame.type === "snapshot_required") owner.replay = false;
          owner.onFrame(frame);
        },
        owner.abort.signal,
      )
      .then(async (handle) => {
        if (!owner.active) {
          await handle.unsubscribe();
          throw new Error("Task subscription was closed.");
        }
        owner.handle = handle;
        return handle;
      })
      .finally(() => {
        owner.opening = null;
      });
    return owner.opening;
  };
  const restore = async (owner: TaskOwner) => {
    try {
      const handle = await open(owner);
      if (owner.active) await handle.ready;
    } catch (cause) {
      // Canceled views no longer hold the connection barrier.
      if (owner.active) throw cause;
    }
  };
  return {
    synchronize: async () => {
      const owners = [...tasks];
      await Promise.all(owners.map(restore));
      return (
        owners.length > 0 &&
        owners.length === tasks.size &&
        owners.every((owner) => owner.active && owner.replay && owner.handle !== null)
      );
    },
    invalidate: () => {
      for (const owner of tasks) {
        owner.handle = null;
        owner.onDisconnect?.();
      }
    },
    subscribeTaskStream: async (
      input,
      onFrame,
      onFailure,
      signal,
      onDisconnect,
    ): Promise<TaskStreamSubscription> => {
      signal?.throwIfAborted();
      const owner: TaskOwner = {
        abort: new AbortController(),
        cursor: input.cursor,
        replay: false,
        active: true,
        opening: null,
        handle: null,
        onFrame,
        onDisconnect,
      };
      const cancel = () => {
        owner.active = false;
        tasks.delete(owner);
        owner.abort.abort();
        signal?.removeEventListener("abort", cancel);
      };
      tasks.add(owner);
      signal?.addEventListener("abort", cancel, { once: true });
      const { status } = remote.readState();
      if (status === "synchronizing" || status === "connected") {
        void open(owner).catch((cause) => {
          if (owner.active) onFailure?.(cause);
        });
      }
      // The local handle survives failed admission so Retry can restore delivery.
      return {
        subscriptionId: crypto.randomUUID(),
        acknowledge: async (cursor) => {
          if (!owner.handle) throw new Error("Task stream is disconnected. Wait for reconnection.");
          const handle = owner.handle;
          await handle.acknowledge(cursor);
          if (owner.handle !== handle)
            throw new Error("The task acknowledgement belongs to an old connection.");
          owner.cursor = cursor;
        },
        unsubscribe: async () => {
          cancel();
          await owner.handle?.unsubscribe();
        },
      };
    },
  };
};

export const waitForRemoteAdmission = async (
  remote: RemoteHostClient,
  signal?: AbortSignal,
): Promise<void> => {
  const admission = Promise.withResolvers<void>();
  const stop = remote.subscribeState((state) => {
    if (state.status === "synchronizing" || state.status === "connected") admission.resolve();
    else if (state.status === "failed")
      admission.reject(new Error(state.failure?.message ?? "The remote connection is inactive."));
  });
  try {
    await (signal ? waitWithAbort(admission.promise, signal) : admission.promise);
  } finally {
    stop();
  }
};
