import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  NO_PROJECT_WORKSPACE_ID,
  REMOTE_BASELINE_CAPABILITIES,
  REMOTE_NO_PROJECT_CAPABILITY,
  REMOTE_PROTOCOL_VERSION,
  REMOTE_RUNNER_CAPABILITIES,
  remoteNegotiationResultSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { openRemoteChannelClient } from "./host-channel.test-support";
import { createCheckout, createRunnerFixture, register } from "./runner-network.test-support";

const run = Effect.runPromise;
const workspaceId = NO_PROJECT_WORKSPACE_ID;

const saveSession = (
  root: string,
  session: {
    runnerId: string;
    sessionId: string;
    workingDirectory: string;
    externalSessionId: string | null;
  },
) => {
  const db = new Database(join(root, "server", "database.sqlite"), { readwrite: true });
  try {
    db.query(
      `INSERT INTO workspace_sessions (workspace_id,id,external_session_id,runtime_kind,runtime_profile_id,runner_id,execution_kind,working_directory,worktree_state,created_at_ms,updated_at_ms)
       VALUES (?,?,?,'codex','codex',?,'session_folder',?,'present',1,1)`,
    ).run(
      workspaceId,
      session.sessionId,
      session.externalSessionId,
      session.runnerId,
      session.workingDirectory,
    );
  } finally {
    db.close();
  }
};

// A real server and a standalone runner on a WebSocket. The server has no workspace and no checkout.
test("a runner keeps, deletes, and restores the folder of a No project session", async () => {
  const { root, server, connect } = await createRunnerFixture();
  const { runnerId } = await connect("alpha");
  expect(await run(server.dispatch("workspace_list", {}))).toEqual([]);
  await run(server.dispatch("workspace_select", { workspaceId }));
  expect(await run(server.dispatch("workspace_list", {}))).toMatchObject([
    { workspaceId, workspaceName: "No project", isActive: true, checkouts: [] },
  ]);

  const sessionId = "session-1";
  const folders = join(await realpath(join(root, "alpha")), "session-folders");
  const workingDirectory = join(folders, sessionId);
  await mkdir(workingDirectory, { recursive: true });
  await writeFile(join(workingDirectory, "notes.md"), "kept");
  saveSession(root, { runnerId, sessionId, workingDirectory, externalSessionId: null });
  // A repository in the folder would go with the folder, so no workspace can use it.
  const nested = await createCheckout(join(workingDirectory, "repo"));
  await expect(register(server, runnerId, nested)).rejects.toThrow(
    "in the session folders of OpenDucktor",
  );
  await rm(nested, { recursive: true });

  const ref = { workspaceId, sessionId };
  const archive = (removeSessionFolder?: { workingDirectory: string }) =>
    run(
      server.dispatch("workspace_session_archive", {
        ...ref,
        confirmStop: false,
        removeWorktree: false,
        ...(removeSessionFolder && { removeSessionFolder }),
      }),
    );
  const restore = () => run(server.dispatch("workspace_session_restore", ref));

  expect((await archive()).executionTarget).toMatchObject({ folderState: "present" });
  expect(await readdir(workingDirectory)).toEqual(["notes.md"]);
  await restore();
  expect((await archive({ workingDirectory })).executionTarget).toMatchObject({
    folderState: "removed",
  });
  expect(existsSync(workingDirectory)).toBe(false);
  expect((await restore()).executionTarget).toEqual({
    kind: "session_folder",
    workingDirectory,
    folderState: "present",
  });
  expect(await readdir(workingDirectory)).toEqual([]);
}, 10000);

test("only a client with the capability sees No project, and an older one keeps its workspaces", async () => {
  const { root, server, connect, controller, configuration } = await createRunnerFixture();
  const { runnerId } = await connect("alpha");
  const repository = await register(server, runnerId, await createCheckout(join(root, "repo")));
  await run(server.dispatch("workspace_select", { workspaceId }));
  const base = configuration.publicEndpoint.replace(/\/$/, "");
  const connectClient = async (optionalCapabilities: string[]) => {
    const { pairing } = await run(controller.startPairing());
    const response = await fetch(`${base}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientKind: "mobile",
        appVersion: "older",
        supportedProtocolVersions: [REMOTE_PROTOCOL_VERSION],
        requiredCapabilities: REMOTE_BASELINE_CAPABILITIES,
        optionalCapabilities,
        pairingCode: pairing!.code,
      }),
    });
    const admission = remoteNegotiationResultSchema.parse(await response.json());
    if (admission.status !== "accepted") throw new Error(admission.failure.message);
    return openRemoteChannelClient(base, admission);
  };
  const readWorkspaces = async (channel: Awaited<ReturnType<typeof connectClient>>) => {
    const reply = await channel.request({ method: "invoke", command: "workspace_list", args: {} });
    return z
      .array(z.object({ workspaceId: z.string(), isActive: z.boolean() }))
      .parse(JSON.parse(reply.body ?? ""));
  };
  saveSession(root, {
    runnerId,
    sessionId: "session-1",
    workingDirectory: join(root, "hidden"),
    externalSessionId: "native-1",
  });
  const countSessions = async (channel: Awaited<ReturnType<typeof connectClient>>) => {
    const reply = await channel.request({
      method: "invoke",
      command: "session_directory_list",
      args: { workspaceId: repository, allWorkspaces: true, order: "recent", limit: 1 },
    });
    return z.object({ total: z.number() }).parse(JSON.parse(reply.body ?? "")).total;
  };
  const older = await connectClient([...REMOTE_RUNNER_CAPABILITIES]);
  expect(await readWorkspaces(older)).toEqual([{ workspaceId: repository, isActive: true }]);
  for (const [command, args] of [
    ["workspace_select", { workspaceId }],
    ["workspace_session_launch", { request: { workspaceId, location: "session_folder" } }],
    ["workspace_session_archive", { workspaceId, sessionId: "session-1" }],
  ] as const) {
    const reply = await older.request({ method: "invoke", command, args });
    expect(JSON.stringify(reply)).toContain("does not support sessions without a project");
  }
  expect(await countSessions(older)).toBe(0);
  await older.close();
  const current = await connectClient([REMOTE_NO_PROJECT_CAPABILITY]);
  expect(await readWorkspaces(current)).toEqual([
    { workspaceId: repository, isActive: false },
    { workspaceId, isActive: true },
  ]);
  expect(await countSessions(current)).toBe(1);
  await current.close();
}, 10000);
