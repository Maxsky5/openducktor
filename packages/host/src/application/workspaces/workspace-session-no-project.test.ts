import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  NO_PROJECT_WORKSPACE_ID,
  type SessionMcpServerOverrides,
  type WorkspaceSessionLaunchRequest,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createFilesystemAdapter } from "../../adapters/filesystem/filesystem-adapter";
import { createMachinePaths } from "../../adapters/filesystem/machine-paths-adapter";
import { createWorktreeFileAdapter } from "../../adapters/filesystem/worktree-file-adapter";
import {
  createSqliteTaskStoreHarness,
  type SqliteTaskStoreTestHarness,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import { HostOperationError } from "../../effect/host-errors";
import { passthroughSessionMcpService } from "../../test-support/agent-asset-test-doubles";
import type { AgentSessionRuntimeAdapterPort } from "../../ports/agent-session-live-adapter-port";
import { AgentSessionMessageRejectedError } from "../../ports/agent-session-send-error";
import { createGitPortTestDouble } from "../../test-support/service-test-doubles";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createPersistenceHarness } from "./test-support/workspace-session-runtime-persistence-harness";

const workspaceId = NO_PROJECT_WORKSPACE_ID;
const run = Effect.runPromise;
let database: SqliteTaskStoreTestHarness;
let dataFolder: string;
beforeEach(async () => {
  database = await createSqliteTaskStoreHarness({ workspaceId });
  dataFolder = await realpath(database.configDir);
});
afterEach(() => database.cleanup());

/** The session services on a real data folder. The Git port fails each call. */
const openServices = async (
  sessionMcp = passthroughSessionMcpService(),
  controls: Partial<Pick<AgentSessionRuntimeAdapterPort, "sendUserMessage">> = {},
) => {
  const h = await createPersistenceHarness(database, "opencode", true, () => controls);
  const machine = {
    paths: createMachinePaths(dataFolder),
    filesystem: createFilesystemAdapter(),
    worktreeFiles: createWorktreeFileAdapter(),
    git: createGitPortTestDouble({}),
    sessionMcp,
  };
  const launchService = h.launchService(undefined, machine);
  let draft = 0;
  const launch = (mcpServerOverrides?: SessionMcpServerOverrides) => {
    draft += 1;
    h.ref.externalSessionId = `native-${draft}`;
    const request: WorkspaceSessionLaunchRequest = {
      runnerId: TEST_RUNNER_ID,
      workspaceId,
      draftId: `draft-${draft}`,
      runtimeKind: h.record.runtimeKind,
      selectedModel: h.record.selectedModel,
      customAgentRoleId: null,
      location: "session_folder",
      parts: [{ kind: "text", text: "Compare two databases" }],
      ...(mcpServerOverrides && { mcpServerOverrides }),
    };
    return run(launchService.launch(request));
  };
  const launched = async () => {
    const { record, failure } = await launch();
    if (!record || failure) throw new Error(failure?.message);
    return record;
  };
  return { h, launch, launched, service: h.workspaceService(machine) };
};
const sessionFolders = () => join(dataFolder, "session-folders");

test("each launch works in its own new folder, named after the session, and runs no Git", async () => {
  const { h, launched } = await openServices();
  const first = await launched();
  const second = await launched();
  for (const record of [first, second])
    expect(record).toMatchObject({
      targetBranch: null,
      externalSessionId: expect.stringContaining("native-"),
      executionTarget: {
        kind: "session_folder",
        workingDirectory: join(sessionFolders(), record.id),
        folderState: "present",
      },
    });
  expect(h.starts.map((start) => start.workingDirectory)).toEqual([
    first.executionTarget.workingDirectory,
    second.executionTarget.workingDirectory,
  ]);
  expect((await readdir(sessionFolders())).sort()).toEqual([first.id, second.id].sort());
});

test("a data folder in a repository refuses the launch and saves nothing", async () => {
  const { h, launch } = await openServices();
  await mkdir(join(dataFolder, ".git"));
  const result = await launch();
  expect(result.status).toBe("failed");
  expect(result.failure?.message).toContain(`Repository: ${dataFolder}. Move`);
  expect(result.sessionId).toBeUndefined();
  expect(h.starts).toEqual([]);
  expect(existsSync(sessionFolders())).toBe(false);
});

test("a launch that saves no session does not create the workspace", async () => {
  const { h, launch, launched } = await openServices({
    ...passthroughSessionMcpService(),
    resolveStrict: () =>
      Effect.fail(new HostOperationError({ operation: "test", message: "No such MCP server" })),
  });
  const result = await launch({ removed: true });
  expect(result.failure?.message).toContain("No such MCP server");
  expect(result.sessionId).toBeUndefined();
  expect(await readdir(sessionFolders())).toEqual([]);
  expect(h.state.createsNoProject).toBe(false);
  await launched();
  expect(h.state.createsNoProject).toBe(true);
});

const rejectSend = () =>
  Effect.fail(
    new AgentSessionMessageRejectedError({ operation: "test", message: "No credit left" }),
  );

test("a rejected first message removes the empty folder, and a retry starts a new runtime session", async () => {
  const { h, launch, service } = await openServices(undefined, { sendUserMessage: rejectSend });
  const { record, session, failure, unsentInstruction } = await launch();
  expect(failure).toMatchObject({ message: "No credit left", cleanupErrors: [] });
  expect(unsentInstruction).toBeDefined();
  expect(session).toBeUndefined();
  expect(record?.externalSessionId).toBeNull();
  expect(h.releases).toMatchObject([{ externalSessionId: "native-1" }]);
  expect(await readdir(sessionFolders())).toEqual([]);
  // No client saw the runtime session that is gone.
  expect(h.updates.every((update) => update.session.externalSessionId === null)).toBe(true);

  h.ref.externalSessionId = "native-2";
  const started = await run(service.start({ workspaceId, sessionId: record!.id }));
  expect(started.session).toMatchObject({
    externalSessionId: "native-2",
    executionTarget: { workingDirectory: join(sessionFolders(), record!.id) },
  });
  expect(await readdir(sessionFolders())).toEqual([record!.id]);
});

test("a rejected first message keeps a folder with files and shows its path", async () => {
  const { h, launch } = await openServices(undefined, {
    sendUserMessage: () =>
      Effect.promise(() => writeFile(join(h.ref.workingDirectory, "notes.md"), "kept")).pipe(
        Effect.andThen(rejectSend()),
      ),
  });
  const { record, failure } = await launch();
  const folder = record!.executionTarget.workingDirectory;
  expect(failure?.message).toContain(`has files, so it stays: ${folder}`);
  expect(await readFile(join(folder, "notes.md"), "utf8")).toBe("kept");
});

test("an uncertain first message keeps the runtime session and its folder", async () => {
  const { h, launch } = await openServices(undefined, {
    sendUserMessage: (_input, options) => {
      options?.onSent?.();
      return Effect.fail(new HostOperationError({ operation: "test", message: "No reply" }));
    },
  });
  const { record, session, unsentInstruction } = await launch();
  expect(unsentInstruction).toBeUndefined();
  expect(session?.externalSessionId).toBe("native-1");
  expect(record?.externalSessionId).toBe("native-1");
  expect(h.releases).toEqual([]);
  expect(await readdir(sessionFolders())).toEqual([record!.id]);
});

test("a failed start removes the empty folder, and a retry creates it again", async () => {
  const mcpFolders: (string | null)[] = [];
  const { h, launch, service } = await openServices({
    ...passthroughSessionMcpService(),
    resolveStrict: ({ overrides, sessionDirectory }) => {
      mcpFolders.push(sessionDirectory);
      return Effect.succeed({ effectiveOverrides: overrides, notices: [], plan: undefined });
    },
  });
  h.state.nativeStart = Effect.fail(
    new HostOperationError({ operation: "test", message: "The runtime did not start" }),
  );
  const { record, failure } = await launch();
  expect(failure?.message).toContain("The runtime did not start");
  expect(await readdir(sessionFolders())).toEqual([]);

  // The user turns a failing server off before the retry. The folder is gone at this time.
  const changed = await run(
    service.setDraftMcpServers({
      workspaceId,
      sessionId: record!.id,
      mcpServerOverrides: { broken: false },
    }),
  );
  expect(changed.mcpServerOverrides).toEqual({ broken: false });
  expect(mcpFolders).toEqual([null]);

  h.state.nativeStart = Effect.void;
  const started = await run(service.start({ workspaceId, sessionId: record!.id }));
  expect(started.session.externalSessionId).toBe("native-1");
  expect(await readdir(sessionFolders())).toEqual([record!.id]);
});

test("archive keeps the folder by default, and deletes it only for the confirmed path", async () => {
  const { launched, service } = await openServices();
  const { id: sessionId, executionTarget } = await launched();
  const { workingDirectory } = executionTarget;
  const file = join(workingDirectory, "notes.md");
  await writeFile(file, "kept");
  const ref = { workspaceId, sessionId };
  const archive = { ...ref, confirmStop: false, removeWorktree: false };

  expect(await run(service.archivePreview(ref))).toMatchObject({
    branchName: null,
    worktreeExists: true,
    sharedWith: [],
    archivedWith: [],
  });
  await run(service.archive(archive));
  expect(existsSync(file)).toBe(true);
  await run(service.restore(ref));

  await expect(
    run(service.archive({ ...archive, removeSessionFolder: { workingDirectory: dataFolder } })),
  ).rejects.toThrow("changed");
  expect(existsSync(file)).toBe(true);

  const archived = await run(
    service.archive({ ...archive, removeSessionFolder: { workingDirectory } }),
  );
  expect(archived.executionTarget).toMatchObject({ folderState: "removed" });
  expect(existsSync(workingDirectory)).toBe(false);

  const restored = await run(service.restore(ref));
  expect(restored.executionTarget).toEqual({
    kind: "session_folder",
    workingDirectory,
    folderState: "present",
  });
  expect(await readdir(workingDirectory)).toEqual([]);
});

test("a folder that another active session uses stays, and an archived user loses it", async () => {
  const { h, launched, service } = await openServices();
  const source = await launched();
  const { workingDirectory } = source.executionTarget;
  const fork = { ...source, id: "fork", externalSessionId: null, manualTitle: "The fork" };
  await run(h.store.create({ workspaceId, session: fork }));
  const archive = (sessionId: string) =>
    service.archive({
      workspaceId,
      sessionId,
      confirmStop: false,
      removeWorktree: false,
      removeSessionFolder: { workingDirectory },
    });

  await expect(run(archive(source.id))).rejects.toThrow("The fork");
  expect(existsSync(workingDirectory)).toBe(true);

  await run(
    h.store.archive({
      workspaceId,
      sessionId: fork.id,
      executionTarget: fork.executionTarget,
      archivedAt: 1,
    }),
  );
  expect(await run(service.archivePreview({ workspaceId, sessionId: source.id }))).toMatchObject({
    sharedWith: [],
    archivedWith: [{ sessionId: fork.id, title: "The fork" }],
  });
  await run(archive(source.id));
  expect(existsSync(workingDirectory)).toBe(false);
  expect(await run(h.store.get({ workspaceId, sessionId: fork.id }))).toMatchObject({
    executionTarget: { kind: "session_folder", folderState: "removed" },
  });
});

test("No project has no worktrees", async () => {
  const { service } = await openServices();
  await expect(run(service.listWorktrees(workspaceId))).rejects.toThrow("No project");
});
