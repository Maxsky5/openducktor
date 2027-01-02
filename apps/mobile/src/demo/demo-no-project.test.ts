import {
  type HostEventEnvelope,
  isNoProjectWorkspace,
  NO_PROJECT_WORKSPACE_ID,
} from "@openducktor/contracts";
import { expect, test } from "bun:test";
import { type Demo, openDemo } from "@/test-support/open-demo";
import { DEMO_RUNNER_ID } from "./demo-world";

const workspaceId = NO_PROJECT_WORKSPACE_ID;

const launch = async (demo: Demo, text: string) => {
  const { record } = await demo.client.workspaceSessionLaunch({
    runnerId: DEMO_RUNNER_ID,
    workspaceId,
    draftId: "draft-1",
    runtimeKind: "claude",
    selectedModel: null,
    customAgentRoleId: null,
    location: "session_folder",
    parts: [{ kind: "text", text }],
  });
  if (!record?.externalSessionId) throw new Error("The demo started no session.");
  const { workingDirectory } = record.executionTarget;
  const ref = {
    runnerId: DEMO_RUNNER_ID,
    workspaceId,
    runtimeKind: "claude" as const,
    workingDirectory,
    externalSessionId: record.externalSessionId,
  };
  return { record, workingDirectory, ref };
};

const filesOf = async (demo: Demo, rootPath: string) => {
  const tree = await demo.client.filesystemRefreshTree({
    runnerId: DEMO_RUNNER_ID,
    rootPath,
    refreshId: "refresh-1",
    mode: "full",
  });
  if (tree.kind !== "snapshot") throw new Error("The demo sent no file list.");
  return tree;
};

test("the first session adds No project to the workspaces, with its own empty folder", async () => {
  const demo = openDemo();
  const events: HostEventEnvelope["channel"][] = [];
  await demo.adapter.host.subscribeRunnerChanges((event) => {
    if ("channel" in event) events.push(event.channel);
  });
  const listed = async () =>
    (await demo.client.workspaceList()).some((entry) => isNoProjectWorkspace(entry.workspaceId));
  // A draft reads the settings before the first session.
  expect((await demo.client.workspaceGetRepoConfig(workspaceId)).workspaceId).toBe(workspaceId);
  expect(await listed()).toBe(false);

  const first = await launch(demo, "What is a monad?");
  await demo.advance(0);
  expect(await listed()).toBe(true);
  expect(events).toEqual(["openducktor://runners-changed"]);
  expect(first.record).toMatchObject({
    targetBranch: null,
    executionTarget: { kind: "session_folder", folderState: "present" },
  });
  const tree = await filesOf(demo, first.workingDirectory);
  expect(tree.entries).toEqual([]);
  expect(tree.context).toMatchObject({ gitDirectory: null, branch: null });

  const second = await launch(demo, "And a functor?");
  expect(second.workingDirectory).not.toBe(first.workingDirectory);
});

test("an archive deletes the folder only when no other active session uses it", async () => {
  const demo = openDemo();
  const { record, ref, workingDirectory } = await launch(demo, "What is a monad?");
  await demo.advance(20_000);
  const messages = await demo.client.agentRuntimeLoadSessionHistory({
    ...ref,
    runtimePolicy: { kind: "claude" },
    limit: 200,
  });
  const fork = await demo.client.workspaceSessionFork({
    workspaceId,
    sessionId: record.id,
    forkPoint: { messageId: messages.at(-1)!.messageId },
    destination: { kind: "same_folder" },
  });
  const archive = (sessionId: string, deletes: boolean) =>
    demo.client.workspaceSessionArchive({
      workspaceId,
      sessionId,
      confirmStop: true,
      removeWorktree: false,
      ...(deletes && { removeSessionFolder: { workingDirectory } }),
    });
  await expect(archive(record.id, true)).rejects.toThrow("Another active session uses this folder");

  await archive(record.id, false);
  const preview = await demo.client.workspaceSessionArchivePreview({
    workspaceId,
    sessionId: fork.record.id,
  });
  expect(preview).toMatchObject({ worktreeExists: true, sharedWith: [] });
  expect(preview.archivedWith?.map(({ sessionId }) => sessionId)).toEqual([record.id]);
  await archive(fork.record.id, true);
  const states = async () =>
    (await demo.client.workspaceSessionListArchived(workspaceId)).map(
      ({ executionTarget }) =>
        executionTarget.kind === "session_folder" && executionTarget.folderState,
    );
  expect(await states()).toEqual(["removed", "removed"]);

  // A restore gives an empty folder to every session that used it.
  await demo.client.workspaceSessionRestore({ workspaceId, sessionId: record.id });
  expect(await states()).toEqual(["present"]);
  expect((await filesOf(demo, workingDirectory)).entries).toEqual([]);
});
