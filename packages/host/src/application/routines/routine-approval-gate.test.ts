import { describe, expect, onTestFinished, test } from "bun:test";
import type {
  AgentSessionLivePendingApprovalRequest,
  AgentSessionLiveRef,
  OdtCaller,
} from "@openducktor/contracts";
import { ODT_ROUTINE_TOOL_RESPONSE_SCHEMAS } from "@openducktor/contracts";
import type { OdtCallerChain } from "@openducktor/contracts/runner-link";
import { Effect, Fiber } from "effect";
import type { JSONType } from "zod";
import { createMcpServerRequestHandlers } from "../../interface/runner-link/server/mcp-server-requests";
import type { RuntimeSessionOwner } from "../../ports/workspace-session-store-port";
import { openRunnerCoreLink } from "../../test-support/runner-core-link";
import { liveSessionSnapshot } from "../../test-support/live-session-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { waitFor } from "../../test-support/wait-for";
import { createRoutineApprovalGate } from "./routine-approval-gate";
import { createRoutineTools } from "./routine-tools";
import { createRoutineHarness } from "./test-support/routine-harness";

const caller: OdtCaller = { runtime: "claude", runtimeSessionId: "caller-1" };
const unexpected = () => Effect.die(new Error("Unexpected tool call."));

/** The gate of a runner and the Routine tools of its server, with the caller session in memory. */
const createGate = async () => {
  const h = await createRoutineHarness("2027-01-04T07:00:00Z");
  const ref: AgentSessionLiveRef = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: h.workspaceId,
    runtimeKind: "claude",
    workingDirectory: "/repo",
    externalSessionId: "caller-1",
  };
  const owner: RuntimeSessionOwner = {
    kind: "workspace",
    runtimeKind: "claude",
    runtimeProfileId: "claude",
    externalSessionId: "caller-1",
    sessionId: "chat-1",
    archived: false,
    roleSnapshotId: null,
  };
  const state = {
    owner,
    chain: ["caller-1"],
    live: true,
    /** The holds on the tool results of the session that no release ended. */
    holds: 0,
    model: {
      runtimeKind: "claude",
      providerId: "claude",
      modelId: "opus",
      variant: "low",
    } as const,
  };
  const savedOwners = { resolve: () => Effect.sync(() => state.owner) };
  const tools = createRoutineTools({
    routines: h.service,
    registry: h.runners.registry,
    settings: h.settings,
    identifyCaller: () =>
      Effect.sync(() => ({
        parent: { target: { ...ref, runtimeProfileId: "claude" } },
        current: state.model,
      })),
  });
  const handlers = createMcpServerRequestHandlers({
    bridgeService: {
      ready: unexpected,
      listWorkspaces: unexpected,
      invokeForwarded: unexpected,
      invokeForwardedSessionTool: unexpected,
    },
    workflowsService: { invokeForwarded: unexpected },
    // The link runs its handlers apart from the test clock.
    routineTools: {
      list: tools.list,
      prepare: (...args) => h.onTestClock(tools.prepare(...args)),
      commit: (...args) => h.onTestClock(tools.commit(...args)),
    },
    savedOwners,
    browserOwners: { requireOwner: unexpected },
  });
  const link = await openRunnerCoreLink({}, undefined, handlers);
  onTestFinished(link.close);
  const { server } = link;
  const shown: AgentSessionLivePendingApprovalRequest[][] = [];
  const callerChain = (): OdtCallerChain => ({
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "claude",
    nativeCaller: caller,
    sessionChain: state.chain,
    end: "root",
  });
  const gate = createRoutineApprovalGate({
    server,
    callerChains: {
      resolve: () => Effect.sync(callerChain),
    },
    live: () => ({
      findRuntimeSession: () => Effect.sync(() => (state.live ? ref : null)),
      holdToolResults: (_ref, held) =>
        Effect.sync(() => {
          state.holds += held ? 1 : -1;
        }),
      publishHostApprovals: (_ref, requests) =>
        Effect.sync(() => {
          shown.push([...requests]);
          return state.live;
        }),
    }),
    timeZone: () => "Europe/Paris",
  });
  const pending = () => shown.at(-1) ?? [];
  const reply = (outcome: "approve_once" | "reject" | "approve_always", message?: string) => {
    const [request] = pending();
    const answered = gate.reply({
      ...ref,
      requestId: request!.requestId,
      outcome,
      ...(message !== undefined && { message }),
    });
    return h.run(answered!);
  };
  const invoke = (toolName: Parameters<typeof gate.invoke>[0], body: Record<string, JSONType>) =>
    h.run(
      gate.invoke(toolName, { ...body, workspaceId: h.workspaceId, caller }).pipe(Effect.result),
    );
  const routines = () => h.run(h.service.list());
  const list = async (input: Record<string, JSONType> = {}) =>
    ODT_ROUTINE_TOOL_RESPONSE_SCHEMAS.odt_list_routines.parse(
      await h.run(tools.list(savedOwners, { ...input, workspaceId: h.workspaceId }, callerChain())),
    ).routines;
  return { h, ref, gate, state, shown, pending, reply, invoke, routines, list };
};

const input = {
  name: "Morning review",
  prompt: "Review the changes.",
  schedule: "0 8 * * *",
};

describe("Routine approval gate", () => {
  test("shows the resolved settings, and creates the Routine only after the approval", async () => {
    const g = await createGate();
    const call = g.invoke("odt_create_routine", input);
    await waitFor(() => g.pending().length === 1);
    expect(await g.routines()).toEqual([]);
    expect(g.state.holds).toBe(1);
    expect(g.pending()[0]).toMatchObject({
      title: "Create Routine “Morning review”",
      supportedReplyOutcomes: ["approve_once", "reject"],
      routineReview: {
        action: "create",
        name: "Morning review",
        details: {
          prompt: "Review the changes.",
          scheduleText: "Every day at 08:00",
          timeZone: "Europe/Paris",
          nextRunAt: "2027-01-05T07:00:00.000Z",
          model: expect.stringContaining("opus · low"),
          runner: "Desk Mac",
          workLocation: "New worktree",
          targetBranch: "origin/main",
          role: null,
          sessionsToKeep: "5",
        },
      },
    });
    await g.reply("approve_once");
    const result = await call;
    expect(result).toMatchObject({
      success: { routine: { name: "Morning review", state: "active", runner: "Desk Mac" } },
    });
    expect(g.pending()).toEqual([]);
    expect(g.state.holds).toBe(0);
    expect(await g.routines()).toMatchObject([{ state: "active" }]);
  });

  test("the list cuts a long prompt, and one Routine has all of it", async () => {
    const g = await createGate();
    const prompt = `${"Review each file. ".repeat(40)}End with a summary.`;
    const { id: routineId } = await g.h.create({
      prompt,
      schedule: {
        kind: "weekly",
        days: ["monday", "friday"],
        time: "08:30",
        timeZone: "Europe/Paris",
      },
    });
    const [listed] = await g.list();
    expect(listed!.prompt.length).toBeLessThan(prompt.length);
    expect(listed).toMatchObject({ routineId, schedule: "30 8 * * 1,5 Europe/Paris" });
    expect(listed!.nextRunAt).toContain("T08:30:00.000+01:00");
    expect((await g.list({ routineId }))[0]!.prompt).toBe(prompt);
  });

  test("a rejection changes nothing and tells the agent", async () => {
    const g = await createGate();
    const call = g.invoke("odt_create_routine", input);
    await waitFor(() => g.pending().length === 1);
    await expect(g.reply("approve_always")).rejects.toThrow("approved once or rejected");
    await g.reply("reject", "Not now.");
    expect(await call).toMatchObject({
      failure: { message: expect.stringContaining("Not now.") },
    });
    expect(await g.routines()).toEqual([]);
  });

  test.each([
    [{ ...input, schedule: "2026-01-01T08:00" }, "date passed"],
    [{ ...input, schedule: "every day at 8" }, "such as 0 8 * * 1-5"],
    [{ ...input, runner: "Nobody" }, "Desk Mac"],
    [{ ...input, role: "Nobody" }, "Reviewer"],
    [{ ...input, prompt: " " }, "prompt"],
  ])("refuses an invalid call before it asks the user: %o", async (body, message) => {
    const g = await createGate();
    expect(await g.invoke("odt_create_routine", body)).toMatchObject({
      failure: { message: expect.stringContaining(message) },
    });
    expect(g.shown).toEqual([]);
  });

  test("an edit shows each changed setting, and changes only these", async () => {
    const g = await createGate();
    const routine = await g.h.create();
    const call = g.invoke("odt_update_routine", {
      routineId: routine.id,
      schedule: "0 9 * * *",
      role: "Reviewer",
    });
    await waitFor(() => g.pending().length === 1);
    expect(g.pending()[0]!.routineReview).toEqual({
      action: "update",
      name: "Morning review",
      changes: [
        {
          setting: "Schedule",
          before: "Every day at 08:00 (UTC)",
          after: "Every day at 09:00 (UTC)",
        },
        { setting: "Custom role", before: "No role", after: "Reviewer" },
      ],
    });
    await g.reply("approve_once");
    await call;
    const [saved] = await g.routines();
    expect(saved!.settings).toEqual({
      ...routine.settings,
      schedule: { kind: "daily", time: "09:00", timeZone: "UTC" },
      customAgentRoleId: "role-1",
    });
  });

  test("an edit changes no setting that its request did not show", async () => {
    const g = await createGate();
    const routine = await g.h.create();
    const { schedule, prompt } = routine.settings;
    const call = g.invoke("odt_update_routine", {
      routineId: routine.id,
      // The agent repeats the current prompt, so the request shows only the new name.
      name: "Daily review",
      prompt,
    });
    await waitFor(() => g.pending().length === 1);
    expect(g.pending()[0]!.routineReview).toMatchObject({ changes: [{ setting: "Name" }] });
    await g.h.run(
      g.h.service.update({ ...g.h.ref(routine.id), changes: { prompt: "Edited by the user." } }),
    );
    await g.reply("approve_once");
    expect((await call)._tag).toBe("Success");
    expect((await g.routines())[0]!.settings).toMatchObject({
      name: "Daily review",
      prompt: "Edited by the user.",
      schedule,
    });
  });

  test("an edit of a setting that changed after its request needs a new request", async () => {
    const g = await createGate();
    const { id: routineId } = await g.h.create();
    const call = g.invoke("odt_update_routine", { routineId, name: "Daily review" });
    await waitFor(() => g.pending().length === 1);
    await g.h.run(g.h.service.update({ ...g.h.ref(routineId), changes: { name: "By the user" } }));
    await g.reply("approve_once");
    expect(await call).toMatchObject({
      failure: { message: expect.stringContaining("changed after the user saw this request") },
    });
    expect((await g.routines())[0]!.settings.name).toBe("By the user");
  });

  test("a resume of a Routine whose settings changed after its request needs a new request", async () => {
    const g = await createGate();
    const { id: routineId } = await g.h.create();
    const ref = g.h.ref(routineId);
    await g.h.run(g.h.service.setPaused({ ...ref, paused: true }));
    const first = g.invoke("odt_update_routine", { routineId, state: "active" });
    await waitFor(() => g.pending().length === 1);
    await g.h.run(g.h.service.update({ ...ref, changes: { prompt: "Delete old branches." } }));
    await g.reply("approve_once");
    expect(await first).toMatchObject({
      failure: { message: expect.stringContaining("changed after the user saw this request") },
    });
    expect((await g.routines())[0]!.state).toBe("paused");

    const second = g.invoke("odt_update_routine", { routineId, state: "active" });
    await waitFor(() => g.pending().length === 1);
    expect(g.pending()[0]!.routineReview).toMatchObject({
      details: { prompt: "Delete old branches." },
    });
    await g.reply("approve_once");
    expect((await second)._tag).toBe("Success");
    expect((await g.routines())[0]!.state).toBe("active");
  });

  test("an edit keeps the OpenCode agent of a Routine, and another harness shows its removal", async () => {
    const g = await createGate();
    const model = { runtimeKind: "opencode", providerId: "claude", modelId: "opus" } as const;
    const { id: routineId } = await g.h.create({
      model: { ...model, variant: "high", profileId: "plan" },
    });
    const edit = async (kind: "opencode" | "codex") => {
      const call = g.invoke("odt_update_routine", {
        routineId,
        model: { ...model, runtimeKind: kind, effort: "low" },
      });
      await waitFor(() => g.pending().length === 1);
      const { routineReview } = g.pending()[0]!;
      await g.reply("approve_once");
      expect((await call)._tag).toBe("Success");
      return routineReview;
    };
    expect(await edit("opencode")).toMatchObject({
      changes: [
        {
          setting: "Model",
          before: "OpenCode · claude · opus · high · agent plan",
          after: "OpenCode · claude · opus · low · agent plan",
        },
      ],
    });
    expect((await g.routines())[0]!.settings.model).toMatchObject({
      variant: "low",
      profileId: "plan",
    });
    expect(await edit("codex")).toMatchObject({
      changes: [{ setting: "Model", after: expect.not.stringContaining("agent") }],
    });
    expect((await g.routines())[0]!.settings.model.profileId).toBeUndefined();
  });

  test("pauses and deletes with the approval of each call", async () => {
    const g = await createGate();
    const { id: routineId } = await g.h.create();
    for (const [tool, body, action] of [
      ["odt_update_routine", { routineId, state: "paused" }, "pause"],
      ["odt_delete_routine", { routineId }, "delete"],
    ] as const) {
      const call = g.invoke(tool, body);
      await waitFor(() => g.pending().length === 1);
      expect(g.pending()[0]!.routineReview).toEqual({ action, name: "Morning review" });
      await g.reply("approve_once");
      expect((await call)._tag).toBe("Success");
      if (action === "pause") expect((await g.routines())[0]!.state).toBe("paused");
    }
    expect(await g.routines()).toEqual([]);
  });

  test("refuses subagents, and a session that cannot ask the user", async () => {
    const g = await createGate();
    g.state.chain = ["native-child", "caller-1"];
    expect(await g.invoke("odt_create_routine", input)).toMatchObject({
      failure: { message: expect.stringContaining("subagent cannot change Routines") },
    });
    g.state.chain = ["caller-1"];
    const { owner } = g.state;
    g.state.owner = { ...owner, delegated: true };
    expect((await g.invoke("odt_create_routine", input))._tag).toBe("Failure");
    g.state.owner = owner;
    g.state.live = false;
    expect(await g.invoke("odt_create_routine", input)).toMatchObject({
      failure: { message: expect.stringContaining("Routines page") },
    });
    expect(await g.routines()).toEqual([]);
  });

  test("the end of the call or of the turn removes the request and changes nothing", async () => {
    const g = await createGate();
    const fiber = Effect.runFork(
      g.gate.invoke("odt_create_routine", { ...input, workspaceId: g.h.workspaceId, caller }),
    );
    await waitFor(() => g.pending().length === 1);
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(g.pending()).toEqual([]);

    const call = g.invoke("odt_create_routine", input);
    await waitFor(() => g.pending().length === 1);
    g.gate.observe({ type: "session_upsert", session: liveSessionSnapshot(g.ref) });
    expect(await call).toMatchObject({
      failure: { message: expect.stringContaining("stopped before the user answered") },
    });
    expect(await g.routines()).toEqual([]);
  });

  test("an earlier approval serves one call with the same input, and no other call", async () => {
    const g = await createGate();
    const approveCall = () =>
      g.h.run(
        g.gate.approveCall({
          toolName: "odt_create_routine",
          workspaceId: g.h.workspaceId,
          caller,
          input,
        }),
      );
    const first = approveCall();
    await waitFor(() => g.pending().length === 1);
    await g.reply("approve_once");
    expect(await first).toBeNull();
    expect(await g.routines()).toEqual([]);

    const other = g.invoke("odt_create_routine", { ...input, name: "Other" });
    await waitFor(() => g.pending().length === 1);
    expect(g.pending()[0]!.routineReview!.name).toBe("Other");
    await g.reply("reject");
    await other;
    expect((await g.invoke("odt_create_routine", input))._tag).toBe("Success");
    expect(await g.routines()).toHaveLength(1);

    const again = g.invoke("odt_create_routine", input);
    await waitFor(() => g.pending().length === 1);
    await g.reply("reject");
    await again;

    const last = approveCall();
    await waitFor(() => g.pending().length === 1);
    await g.reply("approve_once");
    await last;
    g.gate.observe({ type: "session_upsert", session: liveSessionSnapshot(g.ref) });
    const late = g.invoke("odt_create_routine", input);
    await waitFor(() => g.pending().length === 1);
    await g.reply("reject");
    await late;
    expect(await g.routines()).toHaveLength(1);
  });

  test("a date that passed before the approval fails, and nothing is saved", async () => {
    const g = await createGate();
    const call = g.invoke("odt_create_routine", {
      ...input,
      schedule: "2027-01-04T09:00",
    });
    await waitFor(() => g.pending().length === 1);
    await g.h.goTo("2027-01-04T10:00:00Z");
    await g.reply("approve_once");
    expect(await call).toMatchObject({
      failure: { message: expect.stringContaining("This date passed") },
    });
    expect(await g.routines()).toEqual([]);
  });
});
