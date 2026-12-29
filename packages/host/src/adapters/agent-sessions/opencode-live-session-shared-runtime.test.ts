import { unexpectedAgentAssets } from "../../test-support/agent-asset-test-doubles";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import { createWorkflowDesignerApprovalLedger } from "../../application/mcp/workflows/designer-approval-ledger";
import { describe, expect, test } from "bun:test";
import type { OpencodeRuntimeSnapshotSource } from "@openducktor/adapters-opencode-sdk";
import { Effect } from "effect";
import type { AgentSessionLiveAdapterChange } from "../../ports/agent-session-live-adapter-port";
import { createOpenCodeLiveSessionAdapterPreparer } from "./opencode-live-session-adapter";
import {
  createLifecycle,
  createRuntimeHarness,
  runtime,
  runtimeConnection,
} from "./opencode-live-session-adapter.test-support";

const repoA = { runnerId: TEST_RUNNER_ID, workspaceId: "repo-a" };
const repoB = { runnerId: TEST_RUNNER_ID, workspaceId: "repo-b" };
type Workspace = typeof repoA;
const workflowScope = {
  kind: "workflow",
  workspaceId: "repo",
  taskId: "task-1",
  role: "build",
} as const;

const sessionRef = (workspace: Workspace, externalSessionId: string) => ({
  runnerId: workspace.runnerId,
  workspaceId: workspace.workspaceId,
  runtimeKind: "opencode" as const,
  workingDirectory: `/${workspace.workspaceId}/worktree`,
  externalSessionId,
});

const source = (
  workspace: Workspace,
  externalSessionId: string,
): OpencodeRuntimeSnapshotSource => ({
  runnerId: workspace.runnerId,
  workspaceId: workspace.workspaceId,
  externalSessionId,
  workingDirectory: `/${workspace.workspaceId}/worktree`,
  sessionAssociation: workflowScope,
  title: `Session ${externalSessionId}`,
  startedAt: "2026-07-16T10:00:00.000Z",
  runtimeActivity: "idle",
  pendingApprovals: [],
  pendingQuestions: [],
});

const prepareAdapter = (
  harness: ReturnType<typeof createRuntimeHarness>,
  options: {
    changes?: AgentSessionLiveAdapterChange[];
    lostObservations?: string[];
  } = {},
) =>
  Effect.runPromise(
    createOpenCodeLiveSessionAdapterPreparer({
      createAgentAssets: unexpectedAgentAssets,
      resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
      designerApprovals: createWorkflowDesignerApprovalLedger(),
      liveSessionLifecycle: createLifecycle(options.changes ?? []),
      prepareRuntime: harness.prepareRuntime,
    })(
      runtime,
      {
        onObservationLost: (message) => options.lostObservations?.push(message),
        onCleanupFailed: () => undefined,
      },
      runtimeConnection,
    ),
  );

describe("OpenCode live sessions on one shared runtime", () => {
  test("refreshing one repository keeps the sessions of another repository", async () => {
    const sourcesByRepo = new Map([
      [repoA.workspaceId, [source(repoA, "session-a")]],
      [repoB.workspaceId, [source(repoB, "session-b")]],
    ]);
    const harness = createRuntimeHarness({
      readSessionSources: async (workspace) => ({
        sources: sourcesByRepo.get(workspace.workspaceId) ?? [],
        failures: [],
      }),
    });
    const changes: AgentSessionLiveAdapterChange[] = [];
    const prepared = await prepareAdapter(harness, { changes });
    const refresh = prepared.adapter.refreshSnapshots;
    if (!refresh) throw new Error("Expected OpenCode to refresh snapshots.");

    await Effect.runPromise(refresh(repoA));
    await Effect.runPromise(refresh(repoB));
    sourcesByRepo.set(repoA.workspaceId, []);
    changes.length = 0;
    await Effect.runPromise(refresh(repoA));

    expect(harness.sessionSourceReadWorkspaces).toEqual([
      repoA.workspaceId,
      repoB.workspaceId,
      repoA.workspaceId,
    ]);
    expect(changes).toEqual([
      { type: "session_removed", ref: sessionRef(repoA, "session-a"), provenance: "baseline" },
    ]);
    const snapshots = await Effect.runPromise(prepared.adapter.listSnapshots());
    expect(snapshots.map(({ ref }) => ref)).toEqual([sessionRef(repoB, "session-b")]);
  });

  test("builds control results with the request repository", async () => {
    const harness = createRuntimeHarness();
    const prepared = await prepareAdapter(harness);

    await Effect.runPromise(
      prepared.adapter.resumeSession({
        resumeMode: "reattach",
        ...sessionRef(repoA, "session-a"),
        sessionScope: workflowScope,
      }),
    );
    await Effect.runPromise(
      prepared.adapter.resumeSession({
        resumeMode: "reattach",
        ...sessionRef(repoB, "session-b"),
        sessionScope: workflowScope,
      }),
    );

    const snapshots = await Effect.runPromise(prepared.adapter.listSnapshots());
    expect(snapshots.map(({ ref }) => ref)).toEqual([
      sessionRef(repoA, "session-a"),
      sessionRef(repoB, "session-b"),
    ]);
  });

  test("publishes a runtime observation fault to each live session of the runtime", async () => {
    const harness = createRuntimeHarness();
    const changes: AgentSessionLiveAdapterChange[] = [];
    const prepared = await prepareAdapter(harness, { changes });
    for (const ref of [
      sessionRef(repoA, "session-a1"),
      sessionRef(repoA, "session-a2"),
      sessionRef(repoB, "session-b"),
    ]) {
      await Effect.runPromise(
        prepared.adapter.resumeSession({
          resumeMode: "reattach",
          ...ref,
          sessionScope: workflowScope,
        }),
      );
    }
    await Effect.runPromise(prepared.startForwarding());
    changes.length = 0;

    await harness.emit({ type: "fault", message: "connection lost" });

    expect(changes).toEqual(
      [
        sessionRef(repoA, "session-a1"),
        sessionRef(repoA, "session-a2"),
        sessionRef(repoB, "session-b"),
      ].map((ref) => ({
        type: "fault",
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        ref,
        statusUnavailable: true,
        operation: "opencode-live-session.observe-runtime",
        message: "connection lost",
      })),
    );
  });

  test("publishes no runtime observation fault when no session is live", async () => {
    const harness = createRuntimeHarness();
    const changes: AgentSessionLiveAdapterChange[] = [];
    const lostObservations: string[] = [];
    const prepared = await prepareAdapter(harness, { changes, lostObservations });
    await Effect.runPromise(prepared.startForwarding());

    await harness.emit({ type: "fault", message: "connection lost" });

    expect(changes).toEqual([]);
    expect(lostObservations).toEqual(["connection lost"]);
  });
});
