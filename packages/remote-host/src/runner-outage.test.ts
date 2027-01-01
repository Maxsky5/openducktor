import { expect, test } from "bun:test";
import { Database, SQLiteError } from "bun:sqlite";
import { join } from "node:path";
import {
  type AgentSessionLiveSnapshot,
  encodeHostChannelFrame,
  type HostEventEnvelope,
  hostEventEnvelopeSchema,
  splitHostChannelFrame,
} from "@openducktor/contracts";
import { decodeChannelBody } from "@openducktor/contracts/channel";
import type { LinkTransportEnd } from "@openducktor/host";
import { Effect, Result, Stream } from "effect";
import { createSqliteJournalStore } from "../../host/src/adapters/sqlite/runner-store/sqlite-journal-store";
import { createSqliteRunnerStoreManager } from "../../host/src/adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { createCheckout, createRunnerFixture, register } from "./runner-network.test-support";

const run = Effect.runPromise;
const liveFrame = (payload: HostEventEnvelope["payload"]) =>
  encodeHostChannelFrame(
    { type: "host_event" },
    JSON.stringify({ channel: "openducktor://agent-session-live-event", payload }),
  );

/**
 * Writes to the database of a live server. The server can read its settings at the same time, and
 * it runs in this process, so a blocking wait would stop it too.
 */
const whenDatabaseIsFree = async (write: () => void) => {
  for (;;) {
    try {
      return write();
    } catch (cause) {
      if (!(cause instanceof SQLiteError && cause.code === "SQLITE_BUSY")) throw cause;
      await Bun.sleep(5);
    }
  }
};

// A real runner reconnects twice over a socket, after its backoff interval.
test("clients get a notification for what an outage hid, and none for the state before it", async () => {
  const { root, server, connector, restartServer, configuration, enable, wait, connect } =
    await createRunnerFixture();
  let sessions: AgentSessionLiveSnapshot[] = [];
  let link: LinkTransportEnd | undefined;
  // No agent runtime is installed, so the test gives the runner its live sessions.
  const open = connector.connect;
  connector.connect = (...args) =>
    open(...args).pipe(
      Effect.map((transport) => {
        link = {
          ...transport,
          send: (frame) => {
            const { header, body } = splitHostChannelFrame(frame);
            if (!body || JSON.parse(header).type !== "host_event") return transport.send(frame);
            const event = hostEventEnvelopeSchema.parse(JSON.parse(decodeChannelBody(body)));
            return transport.send(
              event.channel === "openducktor://agent-session-live-event" &&
                event.payload.type === "snapshot"
                ? liveFrame({ ...event.payload, sessions })
                : frame,
            );
          },
        };
        return link;
      }),
    );
  const { runnerId } = await connect("alpha");
  const workingDirectory = await createCheckout(join(root, "work"));
  const workspaceId = await register(server, runnerId, workingDirectory);
  const ref = (externalSessionId: string) => ({
    workspaceId,
    runnerId,
    workingDirectory,
    runtimeKind: "codex" as const,
    externalSessionId,
  });
  const session = (
    id: string,
    state: Partial<AgentSessionLiveSnapshot> = {},
  ): AgentSessionLiveSnapshot => ({
    ref: ref(id),
    activity: "running",
    executionEpisodeId: `${id}-episode`,
    title: id,
    startedAt: "2026-12-01T10:00:00.000Z",
    pendingApprovals: [],
    pendingQuestions: [],
    contextUsage: null,
    ...state,
  });
  const db = new Database(join(root, "server", "database.sqlite"), { readwrite: true });
  const local = createSqliteRunnerStoreManager({ configRoot: join(root, "alpha") });
  const asking = (...requestIds: string[]) =>
    session("asks", {
      activity: "waiting_for_question",
      pendingQuestions: requestIds.map((requestId) => ({
        requestId,
        questions: [{ header: "Scope", question: requestId, options: [] }],
      })),
    });
  try {
    for (const id of ["ends", "asks"])
      await whenDatabaseIsFree(() =>
        db
          .query(`INSERT INTO workspace_sessions(workspace_id,id,runtime_kind,runtime_profile_id,runner_id,external_session_id,execution_kind,working_directory,created_at_ms,updated_at_ms)
        VALUES(?,?,'codex','codex',?,?,'local_repo_root',?,1000,1000)`)
          .run(workspaceId, id, runnerId, id, workingDirectory),
      );
    sessions = [session("ends"), asking("Known?")];
    const restarted = await restartServer();
    const notified = Effect.runPromise(
      restarted.server.notificationStream.subscribe({ cursor: null }).pipe(
        Stream.filterMap((frame) =>
          frame.type === "occurrence" ? Result.succeed(frame.selected.occurrence) : Result.failVoid,
        ),
        Stream.take(2),
        Stream.runCollect,
      ),
    );
    await wait(runnerId, "online");
    await run(restarted.controller.disable());
    await wait(runnerId, "offline");
    // The runner saves the end of the turn while it has no link. No live event follows it.
    await run(
      createSqliteJournalStore(local).append({
        kind: "turn_ended",
        ref: ref("ends"),
        completedAtMs: 2000,
        outcome: "failed",
        turn: null,
      }),
    );
    sessions = [session("ends", { activity: "idle" }), asking("Known?", "Missed?")];
    await enable(configuration.listenPort);
    expect(await notified).toMatchObject([
      {
        kind: "agent.session_error",
        navigationTarget: { session: { externalSessionId: "ends" } },
      },
      { kind: "agent.question_asked", status: "Missed?" },
    ]);
  } finally {
    db.close();
    await run(local.dispose());
  }
}, 5000);
