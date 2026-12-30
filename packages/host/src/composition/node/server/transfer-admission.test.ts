import { transferModelProblem } from "../../../application/agent-sessions/transferred-launch";
import { transferEvents } from "./transfer-activity";
import { expect, test } from "bun:test";
import { sideChatStartSchema } from "@openducktor/contracts";
import { Effect, Fiber } from "effect";
import { createTestRunnerRegistry } from "../../../test-support/runner-registry";
import { createTestRunnerConnection } from "../../../test-support/test-runner";
import { CurrentLaunchPosition } from "../../../application/agent-sessions/agent-message-queue-admission";
import {
  createLaunchHarness,
  requestFor,
  modelFor,
} from "../../../application/agent-sessions/test-support/workflow-launch-harness";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import {
  rebindLaunch,
  launchFiles,
  rebindLaunchFile,
  waitForTransferOwner,
} from "./transfer-admission";

test("held work waits through disconnect and recovery and resumes once the owner is online", async () => {
  const scope = { runnerId: crypto.randomUUID(), workspaceId: "workspace" };
  const runners = createTestRunnerRegistry([scope]);
  const run = Effect.runPromise;
  const source = await run(runners.registry.resolve(scope));
  await run(runners.detached(source));
  const resumed: string[] = [];
  const worker = Effect.runFork(
    waitForTransferOwner(runners, scope.runnerId).pipe(
      Effect.andThen(Effect.sync(() => resumed.push("ready"))),
    ),
  );
  const next = createTestRunnerConnection(scope.runnerId);
  await run(runners.attach(next, { appVersion: "1", platform: "linux" }));
  expect(resumed).toEqual([]);
  await run(runners.setStatus(next, "online"));
  await run(Fiber.join(worker));
  expect(resumed).toEqual(["ready"]);
});

test("the final inventory picks up a launch admitted after the first file receipt", () => {
  const launch = (name: string) => ({
    instruction: {
      kind: "message",
      parts: [
        {
          kind: "attachment",
          attachment: {
            id: name,
            name,
            kind: "pdf",
            mime: "application/pdf",
            path: "/source/" + name,
          },
        },
      ],
    },
  });
  const held = {
    launches: new Map([["first", launch("a.pdf")]]),
    files: new Map<string, string>(),
  };
  const first = { kind: "launch" as const, attemptId: "first", basename: "a.pdf" };
  expect(launchFiles(held)).toEqual([first]);
  rebindLaunchFile(held, first, "/target/a.pdf");
  held.launches.set("second", launch("b.pdf"));
  expect(launchFiles(held)).toEqual([{ kind: "launch", attemptId: "second", basename: "b.pdf" }]);
});

const move = { sourceRunnerId: crypto.randomUUID(), targetRunnerId: TEST_RUNNER_ID };
const heldLaunch = { move, refs: [], files: new Map<string, string>() };
const transfer = {
  workingDirectory: "/worktrees/task",
  choices: [
    {
      kind: "opencode" as const,
      sourceProfileId: "opencode",
      selectedId: "team",
      sourceName: "Default",
      usable: [],
    },
    {
      kind: "opencode" as const,
      sourceProfileId: "local",
      selectedId: "remote",
      sourceName: "Local",
      usable: [],
    },
  ],
};

test.each([
  { name: "valid selection", modelId: "model", status: "completed" },
  { name: "missing model", modelId: "missing", status: "failed" },
  { name: "missing provider", providerId: "missing", modelId: "model", status: "failed" },
  { name: "missing effort", variant: "missing", modelId: "model", status: "failed" },
  { name: "missing speed", speed: "missing", modelId: "model", status: "failed" },
])(
  "a held fresh launch checks the mapped profile and exact model ($name)",
  async ({ name: _name, status, ...model }) => {
    const h = await createLaunchHarness("opencode", { runtimeProfileId: "team" });
    const request = requestFor("opencode");
    request.runnerId = move.sourceRunnerId;
    const selectedModel = { ...modelFor("opencode"), ...model };
    request.policy.decision = { startMode: "fresh", selectedModel };
    await Effect.runPromise(rebindLaunch(transfer, heldLaunch, "/source", "id", request));
    const result = await Effect.runPromise(
      Effect.provideService(h.service.launch(request), CurrentLaunchPosition, {
        earlier: new Set<string>(),
        inserted: new Set<string>(),
        transfer,
      }),
    );
    expect(h.catalogLoadInputs).toMatchObject([
      {
        runnerId: TEST_RUNNER_ID,
        workingDirectory: transfer.workingDirectory,
        runtimeProfileId: "team",
      },
    ]);
    expect(result.status).toBe(status);
    expect(h.starts).toHaveLength(status === "completed" ? 1 : 0);
    if (status === "failed") {
      expect(JSON.stringify(result)).toContain(
        selectedModel.providerId + "/" + selectedModel.modelId,
      );
      expect(JSON.stringify(result)).toContain("team");
    }
  },
);

test("a fork inherits the identified session profile and an unmapped selection fails", async () => {
  const sourceSession = {
    runtimeKind: "opencode" as const,
    externalSessionId: "parent",
    workingDirectory: "/source",
  };
  const refs = [
    {
      ...sourceSession,
      runtimeProfileId: "local",
      workspaceId: "workspace",
      runnerId: move.sourceRunnerId,
    },
  ];
  const decision = { startMode: "fork", sourceSession, selectedModel: modelFor("opencode") };
  const args = { policy: { decision } };
  await Effect.runPromise(rebindLaunch(transfer, { ...heldLaunch, refs }, "/source", "id", args));
  expect(args.policy.decision).toMatchObject({
    sourceSession: { workingDirectory: transfer.workingDirectory, runtimeProfileId: "remote" },
    selectedModel: { runtimeProfileId: "remote" },
  });
  await expect(
    Effect.runPromise(
      rebindLaunch(transfer, { ...heldLaunch, refs }, "/source", "id", {
        selectedModel: modelFor("codex"),
      }),
    ),
  ).rejects.toThrow("codex");
});

test("the first question of a side chat keeps the source file until commit and then uses its receipt", async () => {
  const args = sideChatStartSchema.parse({
    parent: { kind: "workspace_session", workspaceId: "workspace", sessionId: "parent" },
    expectedActive: {
      runtimeKind: "opencode",
      workingDirectory: "/source",
      externalSessionId: "parent",
    },
    question: {
      submissionId: "question",
      parts: [
        { kind: "text", text: "Read this." },
        {
          kind: "attachment",
          attachment: {
            kind: "pdf",
            mime: "application/pdf",
            id: "a",
            name: "a.pdf",
            path: "/source/a.pdf",
          },
        },
      ],
    },
  });
  const held = {
    move,
    refs: [],
    files: new Map<string, string>(),
    launches: new Map([["attempt", args]]),
  };
  const key = { kind: "launch" as const, attemptId: "attempt", basename: "a.pdf" };
  expect(launchFiles(held)).toEqual([key]);
  rebindLaunchFile(held, key, "/target/a.pdf");
  expect(launchFiles(held)).toEqual([]);
  expect(args.question?.parts[1]).toMatchObject({ attachment: { path: "/source/a.pdf" } });
  await Effect.runPromise(rebindLaunch(transfer, held, "/source", "attempt", args));
  expect(sideChatStartSchema.parse(args)).toMatchObject({
    expectedActive: { workingDirectory: transfer.workingDirectory, runtimeProfileId: "team" },
    question: {
      submissionId: "question",
      parts: [{ kind: "text", text: "Read this." }, { attachment: { path: "/target/a.pdf" } }],
    },
  });
});

test("move review distinguishes missing, delegated and selectable agent presets", () => {
  const model = { providerId: "provider", modelId: "model" };
  const catalog = {
    models: [
      {
        ...model,
        id: "provider/model",
        providerName: "Provider",
        modelName: "Model",
        variants: [],
      },
    ],
    defaultModelsByProvider: {},
  };
  const child = { ...catalog, profiles: [{ id: "research", mode: "subagent" as const }] };
  expect(transferModelProblem(catalog, "local", model, "research", false)).toBeNull();
  expect(
    transferModelProblem({ ...catalog, profiles: [] }, "local", model, "research", false),
  ).toContain("research");
  expect(transferModelProblem(child, "local", model, "research", false)).toContain("research");
  expect(transferModelProblem(child, "local", model, "research", true)).toBeNull();
  expect(
    transferModelProblem(
      { ...child, models: [...catalog.models, ...catalog.models] },
      "local",
      model,
      "research",
      true,
    ),
  ).toContain("ambiguous");
});

test("a waiting move reacts to its own session and ignores other runner and session events", () => {
  const ref = {
    workspaceId: "repo",
    runnerId: move.sourceRunnerId,
    runtimeKind: "opencode" as const,
    workingDirectory: "/source",
    externalSessionId: "one",
  };
  const events = transferEvents({
    refs: [ref],
    move: {
      ...move,
      kind: "task",
      taskId: "a",
      workspaceId: ref.workspaceId,
      moveId: "move",
      phase: "waiting",
      decision: null,
      problem: null,
      held: [],
      cleanup: [],
      active: [],
    },
  });
  expect(events.relevant({ type: "usage_limit_auto_resume_updated", ref, autoResume: null })).toBe(
    true,
  );
  for (const other of [
    { runnerId: move.targetRunnerId },
    { workspaceId: "other" },
    { externalSessionId: "two" },
  ])
    expect(events.relevant({ type: "session_removed", ref: { ...ref, ...other } })).toBe(false);
  expect(events.owns({ taskId: "b" })).toBe(false);
});
