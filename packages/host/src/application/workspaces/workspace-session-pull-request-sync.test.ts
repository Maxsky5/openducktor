import { describe, expect, test } from "bun:test";
import type {
  PullRequest,
  SessionPullRequestMergeAction,
  WorkspaceSession,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { ProviderPullRequest } from "../../ports/git-provider-port";
import {
  mergeActionSettingsConfig,
  pullRequestProviderTestDouble,
  workspacePullRequestPassFixture,
} from "../../test-support/pull-request-sync-test-doubles";
import type { RunOnCheckout } from "../tasks/sync/task-sync-targets";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import type { WorkspaceSessionService } from "./workspace-session-service";
import { createWorkspaceSessionPullRequestSync } from "./workspace-session-pull-request-sync";

const pullRequest = (
  number: number,
  state: PullRequest["state"] = "open",
  url = `https://github.com/openai/openducktor/pull/${number}`,
): PullRequest => ({
  providerId: "github",
  number,
  url,
  state,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
});

const open = (sourceBranch: string, record: PullRequest): ProviderPullRequest => ({
  record,
  sourceBranch,
  targetBranch: "main",
});

const session = (
  id: string,
  overrides: Partial<WorkspaceSession> & { branchName?: string | null } = {},
): WorkspaceSession => {
  const { branchName = `odt/${id}`, ...rest } = overrides;
  return {
    id,
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "opencode",
    externalSessionId: `external-${id}`,
    executionTarget: {
      kind: "local_worktree",
      workingDirectory: `/worktrees/${id}`,
      branchName,
      worktreeState: "present",
    },
    roleSnapshot: null,
    selectedModel: null,
    generatedTitle: null,
    manualTitle: null,
    targetBranch: null,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ...rest,
  };
};

type ArchiveResult = Effect.Success<
  ReturnType<WorkspaceSessionService["archiveOnMergedPullRequest"]>
>;

type ArchiveInput = Parameters<WorkspaceSessionService["archiveOnMergedPullRequest"]>[0];

const createHarness = ({
  sessions,
  listed = [],
  reads = {},
  globalAction = "keep",
  archive = (record) => Effect.succeed({ outcome: "archived", session: record }),
}: {
  sessions: WorkspaceSession[];
  listed?: ProviderPullRequest[];
  reads?: Record<string, ProviderPullRequest>;
  globalAction?: SessionPullRequestMergeAction;
  archive?: (record: WorkspaceSession) => Effect.Effect<ArchiveResult, HostValidationError>;
}) => {
  const records = new Map(sessions.map((record) => [record.id, record]));
  const published: WorkspaceSession[] = [];
  const archives: Pick<ArchiveInput, "sessionId" | "action" | "mergedHeadOid">[] = [];
  const archived: string[] = [];
  const blocked: { sessionId: string; message: string }[] = [];
  const counts = { listOpen: 0, refresh: 0 };
  const pullRequests = pullRequestProviderTestDouble({
    listOpen: () => Effect.sync(() => (counts.listOpen++, listed)),
    refresh: ({ linkedPullRequest }) =>
      Effect.sync(() => {
        counts.refresh++;
        const read = reads[linkedPullRequest.url];
        if (!read) throw new Error(`Unexpected read of ${linkedPullRequest.url}`);
        return read;
      }),
  });
  const sync = createWorkspaceSessionPullRequestSync({
    store: {
      listActive: () =>
        Effect.succeed([...records.values()].filter((record) => record.archivedAt === null)),
      setPullRequest: ({ sessionId, pullRequest: linked }) =>
        Effect.sync(() => {
          const next = { ...records.get(sessionId)!, pullRequest: linked };
          records.set(sessionId, next);
          return next;
        }),
    },
    settingsConfig: mergeActionSettingsConfig(globalAction),
    publishUpdated: (_workspaceId, record) => Effect.sync(() => void published.push(record)),
    sessions: {
      archiveOnMergedPullRequest: ({ sessionId, action, mergedHeadOid }) => {
        archives.push({ sessionId, action, mergedHeadOid });
        const record = records.get(sessionId)!;
        return archive({ ...record, archivedAt: 2 }).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              if (result.outcome === "archived") records.set(sessionId, result.session);
            }),
          ),
        );
      },
    },
    notifyArchived: (_workspace, record) => archived.push(record.id),
    notifyArchiveBlocked: (_workspace, failure) =>
      blocked.push({ sessionId: failure.session.id, message: failure.message }),
  });
  const pass = workspacePullRequestPassFixture(pullRequests);
  const run = () => Effect.runPromise(sync.sync(pass));
  /** Runs a pass with a second runner that uses the checkout of the first one. */
  const runWith = (runnerId: string, runOn: RunOnCheckout) => {
    const checkouts = new Map(pass.checkouts);
    checkouts.set(runnerId, { ...pass.checkouts.get(TEST_RUNNER_ID)!, run: runOn });
    return Effect.runPromise(Effect.result(sync.sync({ ...pass, checkouts })));
  };
  return {
    run,
    runWith,
    records,
    published,
    archives,
    archived,
    blocked,
    counts,
  };
};

describe("workspace session pull request sync", () => {
  test("links each session to the one open pull request of its branch with one list read", async () => {
    const harness = createHarness({
      sessions: [
        session("a"),
        session("b", { branchName: "odt/a" }),
        session("unavailable", { runnerId: "other-runner", branchName: "odt/a" }),
        session("other"),
        session("ambiguous"),
      ],
      listed: [
        open("odt/a", pullRequest(1)),
        open("odt/ambiguous", pullRequest(2)),
        open("odt/ambiguous", pullRequest(3)),
      ],
    });

    await harness.run();

    expect(harness.records.get("a")?.pullRequest?.number).toBe(1);
    expect(harness.records.get("b")?.pullRequest?.number).toBe(1);
    expect(harness.records.get("other")?.pullRequest).toBeUndefined();
    expect(harness.records.get("unavailable")?.pullRequest).toBeUndefined();
    expect(harness.records.get("ambiguous")?.pullRequest).toBeUndefined();
    expect(harness.published.map((record) => record.id)).toEqual(["a", "b"]);
    expect(harness.counts).toEqual({ listOpen: 1, refresh: 0 });
  });

  test("skips drafts, repository-root sessions, sessions without a branch, and sessions on their target", async () => {
    const harness = createHarness({
      sessions: [
        session("draft", { externalSessionId: null, branchName: "odt/x" }),
        session("no-branch", { branchName: null }),
        {
          ...session("root"),
          executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
        },
        session("on-target", { branchName: "main" }),
        session("own-target", {
          branchName: "release",
          targetBranch: { remote: "origin", branch: "release" },
        }),
      ],
      listed: [
        open("odt/x", pullRequest(1)),
        open("main", pullRequest(2)),
        open("release", pullRequest(3)),
      ],
    });

    await harness.run();

    expect([...harness.records.values()].map((record) => record.pullRequest)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    // Without a candidate that needs it, the pass reads no list.
    expect(harness.counts.listOpen).toBe(0);
  });

  test("refreshes an open link from the list and reads a link that left the list once", async () => {
    const leftList = pullRequest(5);
    const harness = createHarness({
      sessions: [
        session("listed", { pullRequest: pullRequest(4) }),
        session("merged-a", { pullRequest: leftList, branchName: "odt/shared" }),
        session("merged-b", { pullRequest: leftList, branchName: "odt/shared" }),
      ],
      listed: [open("odt/listed", pullRequest(4, "draft"))],
      reads: { [leftList.url]: open("odt/shared", pullRequest(5, "merged")) },
    });

    await harness.run();

    expect(harness.records.get("listed")?.pullRequest?.state).toBe("draft");
    expect(harness.records.get("merged-a")?.pullRequest?.state).toBe("merged");
    expect(harness.records.get("merged-b")?.pullRequest?.state).toBe("merged");
    expect(harness.counts.refresh).toBe(1);
  });

  test("keeps a closed link until a new open pull request of the branch replaces it", async () => {
    const closed = pullRequest(6, "closed_unmerged");
    const harness = createHarness({
      sessions: [
        session("closed", { pullRequest: closed }),
        session("kept", { pullRequest: closed }),
      ],
      listed: [open("odt/closed", pullRequest(7))],
    });

    await harness.run();

    expect(harness.records.get("closed")?.pullRequest?.number).toBe(7);
    expect(harness.records.get("kept")?.pullRequest).toEqual(closed);
  });

  test("never refreshes or saves a read of a link of another repository", async () => {
    const linked = pullRequest(8);
    const harness = createHarness({
      sessions: [session("foreign", { pullRequest: linked })],
      reads: {
        [linked.url]: open(
          "odt/other",
          pullRequest(8, "merged", "https://github.com/other/repo/pull/8"),
        ),
      },
    });

    await harness.run();

    expect(harness.records.get("foreign")?.pullRequest).toEqual(linked);
    expect(harness.published).toEqual([]);
  });

  test("applies the merge action of each merged session, the session choice first", async () => {
    const harness = createHarness({
      globalAction: "archive",
      sessions: [
        session("default", { pullRequest: pullRequest(1, "merged") }),
        session("keep", { pullRequest: pullRequest(2, "merged"), pullRequestMergeAction: "keep" }),
        session("remove", {
          pullRequest: pullRequest(3, "merged"),
          pullRequestMergeAction: "archive_and_remove_worktree",
        }),
        session("open", { pullRequest: pullRequest(4) }),
      ],
      listed: [open("odt/open", pullRequest(4))],
      reads: {
        [pullRequest(3).url]: {
          ...open("odt/remove", pullRequest(3, "merged")),
          headOid: "merged-head",
        },
      },
    });

    await harness.run();

    expect(harness.archives).toEqual([
      { sessionId: "default", action: "archive", mergedHeadOid: null },
      {
        sessionId: "remove",
        action: "archive_and_remove_worktree",
        mergedHeadOid: "merged-head",
      },
    ]);
    expect(harness.archived).toEqual(["default", "remove"]);
    expect(harness.published.map((record) => [record.id, record.archivedAt])).toEqual([
      ["default", 2],
      ["remove", 2],
    ]);
  });

  test("keeps every session with the default Keep session choice", async () => {
    const harness = createHarness({
      sessions: [session("merged", { pullRequest: pullRequest(1, "merged") })],
    });

    await harness.run();

    expect(harness.archives).toEqual([]);
  });

  test("a failed runner stops only its own sessions, is reported, and keeps their archive failures", async () => {
    const failure = new HostOperationError({ operation: "checkout", message: "Folder missing." });
    const harness = createHarness({
      globalAction: "archive",
      sessions: [
        session("other", { runnerId: "b", pullRequest: pullRequest(1, "merged") }),
        session("other-too", { runnerId: "b", pullRequest: pullRequest(2, "merged") }),
        session("linked"),
        session("merged", { pullRequest: pullRequest(3, "merged") }),
      ],
      listed: [open("odt/linked", pullRequest(4))],
      archive: (record) =>
        record.runnerId === "b"
          ? Effect.fail(new HostValidationError({ message: "Branch is protected." }))
          : Effect.succeed({ outcome: "archived", session: record }),
    });
    const blocked = ["other", "other-too"].map((sessionId) => ({
      sessionId,
      message: "Branch is protected.",
    }));
    let calls = 0;

    expect((await harness.runWith("b", (work) => work))._tag).toBe("Success");
    expect(harness.blocked).toEqual(blocked);
    harness.records.set("linked", session("linked"));
    const failed = await harness.runWith("b", () => {
      calls += 1;
      return Effect.fail(failure);
    });
    expect(failed).toMatchObject({ _tag: "Failure", failure });
    expect(calls).toBe(1);
    expect(harness.records.get("linked")?.pullRequest?.number).toBe(4);
    expect(harness.archived).toEqual(["merged"]);

    await harness.runWith("b", (work) => work);
    expect(harness.blocked).toEqual(blocked);
  });

  test("sends nothing for a wait and notifies a repeated failure once", async () => {
    let failing = true;
    const harness = createHarness({
      globalAction: "archive",
      sessions: [
        session("waiting", { pullRequest: pullRequest(1, "merged") }),
        session("failing", { pullRequest: pullRequest(2, "merged") }),
      ],
      archive: (record) =>
        record.id === "waiting"
          ? Effect.succeed({ outcome: "waiting", reason: "busy" })
          : failing
            ? Effect.fail(new HostValidationError({ message: "Branch is protected." }))
            : Effect.succeed({ outcome: "archived", session: record }),
    });

    await harness.run();
    await harness.run();
    failing = false;
    await harness.run();

    expect(harness.blocked).toEqual([{ sessionId: "failing", message: "Branch is protected." }]);
    expect(harness.archived).toEqual(["failing"]);
    expect(harness.archives.filter(({ sessionId }) => sessionId === "waiting")).toHaveLength(3);
  });

  test("reads the merged commit once for a waiting session, and never for another provider", async () => {
    const removal = { pullRequestMergeAction: "archive_and_remove_worktree" as const };
    const justMerged = pullRequest(1);
    const harness = createHarness({
      sessions: [
        session("just-merged", { ...removal, pullRequest: justMerged }),
        session("other-provider", {
          ...removal,
          pullRequest: { ...pullRequest(2, "merged"), providerId: "gitlab" },
        }),
      ],
      reads: {
        [justMerged.url]: {
          ...open("odt/just-merged", pullRequest(1, "merged")),
          headOid: "merged-head",
        },
      },
      archive: () => Effect.succeed({ outcome: "waiting", reason: "busy" }),
    });

    await harness.run();
    await harness.run();

    expect(
      harness.archives.map(({ sessionId, mergedHeadOid }) => [sessionId, mergedHeadOid]),
    ).toEqual([
      ["just-merged", "merged-head"],
      ["other-provider", null],
      ["just-merged", "merged-head"],
      ["other-provider", null],
    ]);
    // The refresh that saw the merge also gave the commit.
    expect(harness.counts.refresh).toBe(1);
  });
});
