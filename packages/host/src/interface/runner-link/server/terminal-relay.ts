import { isRunnerUnavailable } from "../../../application/runners/runner-failure";
import { createTerminalActivityRelay } from "./terminal-activity-relay";
import {
  isTerminalClientMessage,
  TERMINAL_PROTOCOL_VERSION as version,
  type RunnersListResult,
  type TerminalClientMessage,
  type TerminalServerMessage,
} from "@openducktor/contracts";
import { RUNNER_STREAMS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { TerminalClientSession } from "../../../application/terminals/terminal-client-session";
import { TERMINAL_LIMITS } from "../../../application/terminals/terminal-limits";
import { errorMessage } from "../../../effect/host-errors";
import { createSerialGate } from "../../../effect/serial-gate";
import type { RunnerConnection, RunnerRegistryPort } from "../../../ports/runner-registry-port";
import type { RunnerStream } from "../../../ports/runner-stream-port";
import { encodeTerminalStreamFrame, readTerminalFrames } from "../terminal-frames";

type Send = (message: TerminalServerMessage, payload: Uint8Array) => void;
export type OpenTerminalSession = (send: Send) => TerminalClientSession;
type Message<Type extends TerminalClientMessage["type"]> = Extract<
  TerminalClientMessage,
  { type: Type }
>;
type Channel = {
  connection: RunnerConnection;
  abort: AbortController;
  ready: Promise<RunnerStream>;
  closed: Promise<void>;
};
type Host = {
  registry: RunnerRegistryPort;
  subscribe(listener: (runners: RunnersListResult) => void): () => void;
};
const empty = new Uint8Array();
const terminalKey = (runnerId: string, id: string) => runnerId + "/" + id;

/** Keep the observations of one client across link replacements. Never replay input. */
export const createTerminalRelay =
  ({ registry, subscribe }: Host): OpenTerminalSession =>
  (send) => {
    const channels = new Map<string, Channel>();
    const lists = new Map<string, Message<"observe_list">>();
    const attached = new Map<string, Message<"attach">>();
    const grids = new Map<string, Message<"resize">>();
    const activity = createTerminalActivityRelay((message) => send(message, empty));
    const gate = createSerialGate();
    let closed = false;
    const fail = (cause: unknown, message?: TerminalClientMessage) => {
      if (closed) return;
      const failure = {
        version,
        type: "protocol_error",
        failure: { code: "protocol_error", message: errorMessage(cause) },
      } as const;
      send(
        message && "terminalId" in message
          ? { ...failure, runnerId: message.runnerId, terminalId: message.terminalId }
          : failure,
        empty,
      );
    };
    const disconnect = (runnerId: string) => {
      const channel = channels.get(runnerId);
      channels.delete(runnerId);
      channel?.abort.abort();
      if (!closed) activity.disconnect(runnerId);
    };
    const forget = (key: string) => {
      attached.delete(key);
      grids.delete(key);
    };
    const receive = (runnerId: string, message: TerminalServerMessage, payload: Uint8Array) => {
      if ("runnerId" in message && message.runnerId !== undefined && message.runnerId !== runnerId)
        throw new Error("The terminal response belongs to a different runner.");
      if ("subscriptionId" in message && lists.get(message.subscriptionId)?.runnerId !== runnerId)
        return;
      if (
        message.type === "activity_snapshot_start" ||
        message.type === "activity_snapshot_end" ||
        message.type === "activity_updated" ||
        message.type === "activity_removed"
      )
        return activity.receive(runnerId, message);
      if (
        message.type === "terminal_forgotten" ||
        (message.type === "protocol_error" &&
          message.terminalId &&
          message.failure.code === "terminal_forgotten")
      )
        forget(terminalKey(runnerId, message.terminalId!));
      send(message, payload);
    };
    const open = (connection: RunnerConnection) => {
      const { runnerId } = connection.authority;
      const abort = new AbortController();
      const ready = Promise.withResolvers<RunnerStream>();
      const exchange = connection.link.exchange({ purpose: "terminal" }, async (stream) => {
        ready.resolve(stream);
        for await (const { message, payload } of readTerminalFrames(stream)) {
          if (closed || abort.signal.aborted || !registry.isCurrent(connection)) return;
          if (isTerminalClientMessage(message))
            throw new Error("Unexpected terminal message direction.");
          receive(runnerId, message, payload);
        }
      });
      const done = Effect.runPromise(exchange, { signal: abort.signal })
        .then(
          () => undefined,
          (cause) => {
            ready.reject(cause);
            if (!abort.signal.aborted && registry.isCurrent(connection)) fail(cause);
          },
        )
        .finally(() => {
          if (channels.get(runnerId)?.abort === abort) disconnect(runnerId);
        });
      const channel = { connection, abort, ready: ready.promise, closed: done };
      channels.set(runnerId, channel);
      return channel;
    };
    function* observations(runnerId: string): Generator<TerminalClientMessage> {
      if (activity.observing()) yield { type: "observe_activity", version };
      for (const watch of lists.values()) {
        if (watch.runnerId === runnerId) yield watch;
      }
      for (const watch of attached.values()) {
        if (watch.runnerId !== runnerId) continue;
        yield watch;
        const grid = grids.get(terminalKey(runnerId, watch.terminalId));
        if (grid) yield grid;
      }
    }
    const write = (
      connection: RunnerConnection,
      message: TerminalClientMessage,
      payload: Uint8Array = empty,
    ) =>
      Effect.gen(function* () {
        const { runnerId } = connection.authority;
        if (message.type === "observe_list" && "workspaceId" in message.filter) {
          const check = yield* Effect.result(
            registry.check(connection, message.filter.workspaceId),
          );
          if (check._tag === "Failure") {
            if (isRunnerUnavailable(check.failure, runnerId)) return yield* check.failure;
            return fail(check.failure, message);
          }
        }
        if (closed || !registry.isCurrent(connection)) return;
        const channel = channels.get(runnerId) ?? open(connection);
        yield* Effect.tryPromise({
          try: async () => {
            const stream = await channel.ready;
            if (!closed && registry.isCurrent(connection))
              await stream.write(encodeTerminalStreamFrame({ message, payload }));
          },
          catch: (cause) => cause,
        });
      });
    const transmit = (
      runnerId: string,
      message?: TerminalClientMessage,
      payload: Uint8Array = empty,
    ) => {
      // Capture subscriptions when this frame enters the lane. Later requests send their own updates.
      const prior = channels.get(runnerId);
      const watches = prior ? [] : [...observations(runnerId)];
      if (!message && !watches.length) return Effect.void;
      return gate.run(
        runnerId,
        Effect.gen(function* () {
          if (closed || (!message && channels.has(runnerId))) return;
          const connection = yield* registry.resolve({ runnerId }, RUNNER_STREAMS);
          if (closed) return;
          const existing = channels.get(runnerId);
          if (existing && existing.connection !== connection) disconnect(runnerId);
          if (prior && channels.get(runnerId) !== prior) {
            if (message?.type === "input")
              fail(
                new Error(
                  "The terminal connection changed. Check the terminal before sending input.",
                ),
                message,
              );
            return;
          }
          if (channels.has(runnerId)) {
            if (message) yield* write(connection, message, payload);
            return;
          }
          // The first pending write can reach the new link before the online event enters this lane.
          // The watches include the last acknowledgement and the size of each attached terminal.
          for (const watch of watches) yield* write(connection, watch);
          if (
            message?.type === "input" ||
            (message?.type === "resize" && !watches.includes(message))
          )
            yield* write(connection, message, payload);
        }).pipe(
          Effect.catch((cause) =>
            Effect.sync(() => {
              if (closed) return;
              if (message?.type !== "input" && isRunnerUnavailable(cause, runnerId)) {
                activity.disconnect(runnerId);
                return;
              }
              fail(cause, message);
            }),
          ),
        ),
      );
    };
    const resume = (list: RunnersListResult) => {
      for (const { runnerId, status, capabilities } of list.runners) {
        const channel = channels.get(runnerId);
        if (channel && (status !== "online" || !registry.isCurrent(channel.connection)))
          disconnect(runnerId);
        if (status === "online" && capabilities.includes(RUNNER_STREAMS) && !channels.has(runnerId))
          Effect.runFork(transmit(runnerId));
      }
    };
    const unsubscribe = subscribe(resume);
    return {
      handle: (message, payload) =>
        Effect.suspend(() => {
          if (closed) return Effect.void;
          if (message.type === "observe_activity" || message.type === "unobserve_activity") {
            if (message.type === "unobserve_activity") {
              activity.stop();
              return Effect.forEach([...channels.keys()], (id) => transmit(id, message), {
                concurrency: "unbounded",
                discard: true,
              });
            }
            return registry.list().pipe(
              Effect.flatMap(({ runners }) => {
                if (closed) return Effect.void;
                const owners = runners
                  .filter(
                    (row) => row.status === "online" && row.capabilities.includes(RUNNER_STREAMS),
                  )
                  .map((row) => row.runnerId);
                activity.start(owners);
                return Effect.forEach(owners, (id) => transmit(id, message), {
                  concurrency: "unbounded",
                  discard: true,
                });
              }),
              Effect.catch((cause) => Effect.sync(() => fail(cause))),
            );
          }
          if (message.type === "unobserve_list") {
            const owner = lists.get(message.subscriptionId);
            lists.delete(message.subscriptionId);
            return owner && channels.has(owner.runnerId)
              ? transmit(owner.runnerId, message)
              : Effect.void;
          }
          if (message.type === "observe_list") {
            const previous = lists.get(message.subscriptionId);
            if (!previous && lists.size >= TERMINAL_LIMITS.listSubscriptionsPerClient)
              return Effect.sync(() =>
                fail(new Error("Close an unused terminal list before observing another.")),
              );
            if (previous && previous.runnerId !== message.runnerId)
              Effect.runFork(
                transmit(previous.runnerId, {
                  version,
                  type: "unobserve_list",
                  subscriptionId: message.subscriptionId,
                }),
              );
            lists.set(message.subscriptionId, message);
          } else {
            const key = terminalKey(message.runnerId, message.terminalId);
            if (message.type === "attach") attached.set(key, message);
            if (message.type === "detach") forget(key);
            if (message.type === "resize" && attached.has(key)) grids.set(key, message);
            if (message.type === "ack") {
              const watch = attached.get(key);
              if (watch) attached.set(key, { ...watch, lastConsumedSequence: message.sequenceEnd });
            }
          }
          return transmit(message.runnerId, message, payload);
        }),
      close: () =>
        Effect.promise(async () => {
          closed = true;
          unsubscribe();
          activity.stop();
          const pending = [...channels.values()];
          for (const channel of pending) channel.abort.abort();
          await Promise.all(pending.map((channel) => channel.closed));
          channels.clear();
        }),
    };
  };
