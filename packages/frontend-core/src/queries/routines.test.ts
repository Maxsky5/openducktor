import { expect, test } from "bun:test";
import { QueryObserver } from "@tanstack/react-query";
import type { RoutineChangeListener } from "../connection/host-connection";
import { connectionReconnectedEvent } from "../recovery/connection-control-events";
import { createRoutineFixture } from "../test-support/routine-fixture";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import {
  observeRoutineChanges,
  routineHistoryQueryOptions,
  routineRunsQueryOptions,
  routinesQueryOptions,
} from "./routines";

test("a Routine event reads the list, the history, and only the runs of that Routine again", async () => {
  const reads: string[] = [];
  let emit: RoutineChangeListener = () => {
    throw new Error("The observer did not subscribe.");
  };
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      client: {
        routinesList: async () => {
          reads.push("list");
          return [createRoutineFixture()];
        },
        routineHistoryList: async () => {
          reads.push("history");
          return [];
        },
        routineRunsList: async ({ routineId }) => {
          reads.push(routineId);
          return [];
        },
      },
      subscribeRoutineChanges: async (listener) => {
        emit = listener;
        return () => {};
      },
    }),
  });
  const { queryClient } = connection;
  const ref = (routineId: string) => ({ workspaceId: "repo", routineId });
  const stops = [
    observeRoutineChanges(queryClient),
    new QueryObserver(queryClient, routinesQueryOptions()).subscribe(() => {}),
    new QueryObserver(queryClient, routineHistoryQueryOptions(null)).subscribe(() => {}),
    new QueryObserver(queryClient, routineRunsQueryOptions(ref("routine-1"))).subscribe(() => {}),
    new QueryObserver(queryClient, routineRunsQueryOptions(ref("routine-2"))).subscribe(() => {}),
  ];
  try {
    await queryClient.refetchQueries();
    reads.length = 0;
    await emit({ workspaceId: "repo", routineId: "routine-1" });
    expect(reads.toSorted()).toEqual(["history", "list", "routine-1"]);

    reads.length = 0;
    await emit(connectionReconnectedEvent(false, { hostChanged: false, missedEventNames: [] }));
    expect(reads).toEqual([]);
    await emit(connectionReconnectedEvent(true, { hostChanged: false, missedEventNames: [] }));
    expect(reads.toSorted()).toEqual(["history", "list", "routine-1", "routine-2"]);
  } finally {
    for (const stop of stops) stop();
    await connection.dispose();
  }
});
