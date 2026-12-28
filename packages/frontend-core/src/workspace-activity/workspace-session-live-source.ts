import type {
  AgentSessionLiveAttachInput,
  AgentSessionLiveEnvelope,
  AgentSessionLiveSnapshotEnvelope,
} from "@openducktor/contracts";
import { runnerWorkspaceKey } from "@openducktor/core";
import { createAgentSessionLiveAttachment } from "@openducktor/host-client";
import { createContext } from "react";
import { errorMessage } from "../lib/errors";

type Listener = (envelope: AgentSessionLiveEnvelope) => void;
type Observe = (input: AgentSessionLiveAttachInput, listener: Listener) => Promise<() => void>;
export type WorkspaceSessionLiveSource = {
  observeWorkspace: (input: AgentSessionLiveAttachInput, listener: Listener) => () => void;
  observeAgentSessionLive: Observe;
};
/** One transport observation. It stays unopened until the activity observer starts it. */
type Connection = {
  activityListener: Listener | null;
  opened: ReturnType<typeof Promise.withResolvers<void>>;
  stop: (() => void) | null;
  failure: Error | null;
  closed: boolean;
  hadController: boolean;
};
type Controller = {
  receive: Listener;
  /** Holds new changes until the next connection sends its snapshot. */
  loseConnection: () => void;
};
/** The controllers belong to the checkout, so each new connection serves all of them. */
type Checkout = { connection: Connection; controllers: Set<Controller> };

const createConnection = (hadController: boolean): Connection => ({
  activityListener: null,
  opened: Promise.withResolvers<void>(),
  stop: null,
  failure: null,
  closed: false,
  hadController,
});

/**
 * The activity observer owns the transport. Controllers use that same ordered stream, and move to
 * the next connection when the observer replaces one, whichever of them attaches first.
 */
export const createWorkspaceSessionLiveSource = (
  observe: Observe,
  attach: (input: AgentSessionLiveAttachInput) => Promise<AgentSessionLiveSnapshotEnvelope>,
): WorkspaceSessionLiveSource => {
  const checkouts = new Map<string, Checkout>();
  const checkoutOf = (input: AgentSessionLiveAttachInput): Checkout => {
    const key = runnerWorkspaceKey(input);
    let checkout = checkouts.get(key);
    if (!checkout) {
      checkout = { connection: createConnection(false), controllers: new Set() };
      checkouts.set(key, checkout);
    }
    return checkout;
  };
  const start = (
    input: AgentSessionLiveAttachInput,
    { controllers }: Checkout,
    connection: Connection,
  ) => {
    const deliver = (envelope: AgentSessionLiveEnvelope) => {
      if (connection.closed) return;
      connection.activityListener?.(envelope);
      for (const controller of Array.from(controllers)) controller.receive(envelope);
    };
    void observe(input, deliver).then(
      (stop) => {
        if (connection.closed) stop();
        else connection.stop = stop;
        connection.opened.resolve();
      },
      (cause: unknown) => {
        if (connection.closed) return;
        connection.failure = new Error(errorMessage(cause), { cause });
        deliver({
          type: "fault",
          runnerId: input.runnerId,
          workspaceId: input.workspaceId,
          message: errorMessage(cause),
        });
        connection.opened.resolve();
      },
    );
  };
  const observeWorkspace = (
    input: AgentSessionLiveAttachInput,
    listener: Listener,
  ): (() => void) => {
    const checkout = checkoutOf(input);
    const { connection } = checkout;
    connection.activityListener = listener;
    start(input, checkout, connection);
    return () => {
      if (connection.closed) return;
      connection.closed = true;
      connection.stop?.();
      checkout.connection = createConnection(checkout.controllers.size > 0);
      for (const controller of checkout.controllers) controller.loseConnection();
      connection.opened.resolve();
    };
  };
  const observeAgentSessionLive: Observe = async (input, listener) => {
    const checkout = checkoutOf(input);
    let stopped = false;
    let hasSnapshot = false;
    const createAttachment = () =>
      createAgentSessionLiveAttachment(input, (envelope) => {
        if (!stopped) listener(envelope);
      });
    let attachment = createAttachment();
    const controller: Controller = {
      receive: (envelope) => {
        if (
          envelope.type === "snapshot" &&
          envelope.isConnectionSnapshot &&
          envelope.runnerId === input.runnerId &&
          envelope.workspaceId === input.workspaceId
        ) {
          hasSnapshot = true;
          if (envelope.historyReplayGap) attachment.restart();
          attachment.install(envelope);
        } else {
          attachment.accept(envelope);
        }
      },
      loseConnection: () => {
        attachment = createAttachment();
        // Changes can be missing between the state that this controller has and the next snapshot.
        if (hasSnapshot) attachment.restart();
        hasSnapshot = false;
      },
    };
    checkout.controllers.add(controller);
    const failed = checkout.connection;
    // A later controller attachment comes from an explicit read-model retry.
    if (failed.hadController && failed.failure) {
      failed.failure = null;
      failed.opened = Promise.withResolvers<void>();
      start(input, checkout, failed);
    }
    try {
      while (!hasSnapshot) {
        const { connection } = checkout;
        connection.hadController = true;
        await connection.opened.promise;
        if (connection.failure) throw connection.failure;
        if (!connection.closed && !hasSnapshot) {
          try {
            const snapshot = await attach(input);
            if (!connection.closed && !hasSnapshot) {
              hasSnapshot = true;
              attachment.install(snapshot);
            }
          } catch (cause) {
            // A stream snapshot or a new connection can replace this read before it fails.
            if (!connection.closed && !hasSnapshot) throw cause;
          }
        }
        // The observer opens a replacement in the same task that closes the connection.
        if (connection.closed && !checkout.connection.activityListener)
          throw new Error(`Workspace '${input.workspaceId}' closed during session attachment.`);
      }
      return () => {
        stopped = true;
        checkout.controllers.delete(controller);
      };
    } catch (cause) {
      stopped = true;
      checkout.controllers.delete(controller);
      throw cause;
    }
  };
  return { observeWorkspace, observeAgentSessionLive };
};

export const WorkspaceSessionLiveSourceContext = createContext<WorkspaceSessionLiveSource | null>(
  null,
);
