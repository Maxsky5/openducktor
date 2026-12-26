import type {
  FirstMessageComment,
  WorkspaceSessionLaunchRequest,
  WorkspaceSessionLaunchResult,
  WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { workspaceSessionKey } from "./workspace-session-operation-gate";

const MAX_REMEMBERED_LAUNCHES = 500;

/** Keeps the latest launches in `launches`, so the map cannot grow without a limit. */
export const rememberLaunch = <Value>(
  launches: Map<string, Value>,
  key: string,
  value: Value,
): void => {
  launches.delete(key);
  if (launches.size >= MAX_REMEMBERED_LAUNCHES) {
    const oldestKey = launches.keys().next().value;
    if (oldestKey !== undefined) launches.delete(oldestKey);
  }
  launches.set(key, value);
};

type ReservedLaunch = {
  request: WorkspaceSessionLaunchRequest;
  settled: Effect.Effect<WorkspaceSessionLaunchResult>;
};

/** Follows the launches that save their session under the ID that a draft reserved. */
export const createReservedSessionLaunches = () => {
  /** The launches in progress, by their reserved session ID. */
  const running = new Map<string, ReservedLaunch>();
  /** The comments of the first message that each ended launch gave to its session, or null. */
  const endedLaunches = new Map<string, FirstMessageComment[] | null>();
  return {
    track: (
      request: WorkspaceSessionLaunchRequest,
      settled: ReservedLaunch["settled"],
    ): Effect.Effect<void> => {
      const { workspaceId, sessionId } = request;
      if (sessionId === undefined) return Effect.void;
      const key = workspaceSessionKey({ workspaceId, sessionId });
      const launch = { request, settled };
      running.set(key, launch);
      // The caller can leave, so another fiber follows the launch.
      return Effect.exit(settled).pipe(
        Effect.andThen((exit) =>
          Effect.sync(() => {
            if (running.get(key) !== launch) return;
            running.delete(key);
            if (exit._tag === "Success")
              rememberLaunch(endedLaunches, key, sentCommentsOf(request, exit.value));
          }),
        ),
        Effect.forkDetach,
        Effect.asVoid,
      );
    },
    /**
     * The comments of the first message that the session with a reserved ID got, after its launch
     * ends. It is null when the session did not get the message, and for an unknown launch, as
     * after a host restart.
     */
    firstMessageComments: (
      ref: WorkspaceSessionRefInput,
    ): Effect.Effect<FirstMessageComment[] | null> =>
      Effect.suspend(() => {
        const key = workspaceSessionKey(ref);
        const launch = running.get(key);
        return launch
          ? launch.settled.pipe(Effect.map((result) => sentCommentsOf(launch.request, result)))
          : Effect.succeed(endedLaunches.get(key) ?? null);
      }),
    /**
     * Runs the release of a draft that its client leaves. While the draft starts, the release waits
     * for the result in the background and this returns true at once. The release itself keeps the
     * tools of a saved session. A host shutdown ends the launch and stops all tools itself.
     */
    releaseDraft: <E>(
      ref: WorkspaceSessionRefInput,
      release: Effect.Effect<boolean, E>,
      onFailure: (cause: E) => Effect.Effect<void>,
    ): Effect.Effect<boolean, E> =>
      Effect.suspend(() => {
        const launch = running.get(workspaceSessionKey(ref));
        if (!launch) return release;
        return launch.settled.pipe(
          Effect.andThen(release),
          Effect.catch(onFailure),
          Effect.forkDetach,
          Effect.as(true),
        );
      }),
  };
};

/** The runtime accepted the first message, or the message queue of the session has it. */
const gotFirstMessage = (result: WorkspaceSessionLaunchResult): boolean =>
  result.acceptedMessage !== undefined ||
  result.status === "completed" ||
  result.startupProgress?.instruction?.state === "queued";

const sentCommentsOf = (
  { firstMessageComments = [] }: WorkspaceSessionLaunchRequest,
  result: WorkspaceSessionLaunchResult,
): FirstMessageComment[] | null => (gotFirstMessage(result) ? firstMessageComments : null);
