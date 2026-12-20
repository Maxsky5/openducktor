import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import { describe, expect, test } from "bun:test";
import {
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  type RuntimeApprovalReplyOutcome,
  type RuntimeSessionScope,
} from "@openducktor/contracts";
import type { AgentEvent } from "@openducktor/core";
import { Effect } from "effect";
import { createWorkflowDesignerApprovalLedger } from "../../application/mcp/workflows/designer-approval-ledger";
import { createTestOpenCodeLiveSessionAdapterPreparer as createOpenCodeLiveSessionAdapterPreparer } from "./opencode-live-session-adapter.test-support";
import {
  createLifecycle,
  createRuntimeHarness,
  ref,
  runtime,
  ignoreObservationLoss,
} from "./opencode-live-session-adapter.test-support";

const roles = ["spec", "planner", "build", "qa"] as const;
const permittedWrite = {
  spec: "odt_set_task_artifact",
  planner: "odt_set_task_artifact",
  build: "odt_apply_workflow_event",
  qa: "odt_set_task_artifact",
};

describe("OpenCode approval authorization at the host reply boundary", () => {
  test.each(roles)(
    "enforces %s eligibility for native requests and keeps explicit rejection available",
    async (role) => {
      const harness = createRuntimeHarness();
      const prepared = await Effect.runPromise(
        createOpenCodeLiveSessionAdapterPreparer({
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          liveSessionLifecycle: createLifecycle([]),
          prepareRuntime: harness.prepareRuntime,
        })(runtime, ignoreObservationLoss),
      );
      const adapter = prepared.adapter;
      await Effect.runPromise(
        adapter.resumeSession({
          ...ref,
          resumeMode: "reattach",
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role },
        }),
      );
      await Effect.runPromise(prepared.startForwarding());
      const cases = [
        {
          permission: `functions.openducktor_${permittedWrite[role]}`,
          mutation: "mutating" as const,
          allowed: true,
        },
        { permission: "odt_create_task", mutation: "mutating" as const, allowed: true },
        { permission: "odt_set_task_artifact", mutation: "mutating" as const, allowed: true },
        {
          permission: "functions.openducktor_odt_browser_click",
          mutation: "unknown" as const,
          allowed: true,
        },
        { permission: "odt_browser_snapshot", mutation: "unknown" as const, allowed: true },
        // The Builder role has every OpenDucktor tool, so only the other roles miss one.
        ...(role === "build"
          ? []
          : [
              {
                permission: "odt_apply_workflow_event",
                mutation: "mutating" as const,
                allowed: false,
              },
            ]),
        { permission: "openducktor_odt_future_tool", mutation: "unknown" as const, allowed: false },
        { permission: "odt_list_workspaces", mutation: "read_only" as const, allowed: true },
        { permission: "edit", mutation: "mutating" as const, allowed: role === "build" },
        { permission: "shell", mutation: "mutating" as const, allowed: role === "build" },
        { permission: "subagent", mutation: "unknown" as const, allowed: true },
        { permission: "shell", mutation: "read_only" as const, allowed: true },
        { permission: "shell", mutation: "unknown" as const, allowed: true },
        { permission: "other_mcp_tool", mutation: "unknown" as const, allowed: true },
      ];
      for (const [index, entry] of cases.entries()) {
        const nativeRequestId = `native-${index}`;
        await harness.emit({
          type: "session_event",
          externalSessionId: ref.externalSessionId,
          event: {
            type: "approval_required",
            externalSessionId: ref.externalSessionId,
            timestamp: "2026-07-16T10:02:00.000Z",
            requestId: nativeRequestId,
            requestType: "permission_grant",
            title: entry.permission,
            action: { name: entry.permission },
            supportedReplyOutcomes: ["approve_once", "approve_always", "reject"],
            mutation: entry.mutation,
          },
        });
        const read = await Effect.runPromise(adapter.readSnapshot(ref));
        if (read.type !== "live") throw new Error("Expected an attached session");
        const requestId = read.session.pendingApprovals[0]!.requestId;
        const before = harness.approvalReplies.length;
        if (entry.allowed) {
          await Effect.runPromise(
            adapter.replyApproval({ ...ref, requestId, outcome: "approve_always" }),
          );
          expect(harness.approvalReplies.at(-1)).toMatchObject({
            nativeRequestId,
            outcome: "approve_always",
          });
        } else {
          for (const outcome of [
            "approve_once",
            "approve_always",
          ] satisfies RuntimeApprovalReplyOutcome[]) {
            await expect(
              Effect.runPromise(adapter.replyApproval({ ...ref, requestId, outcome })),
            ).rejects.toThrow(`The ${role} role cannot approve`);
          }
          expect(harness.approvalReplies).toHaveLength(before);
          const pending = await Effect.runPromise(adapter.readSnapshot(ref));
          if (pending.type !== "live") throw new Error("Expected pending state to remain live");
          expect(pending.session.pendingApprovals[0]?.requestId).toBe(requestId);
          await Effect.runPromise(adapter.replyApproval({ ...ref, requestId, outcome: "reject" }));
          expect(harness.approvalReplies.at(-1)).toMatchObject({
            nativeRequestId,
            outcome: "reject",
          });
        }
      }
      await Effect.runPromise(prepared.discard());
    },
  );

  test.each(roles)("checks %s child-owned requests through the workflow ancestor", async (role) => {
    const harness = createRuntimeHarness();
    const prepared = await Effect.runPromise(
      createOpenCodeLiveSessionAdapterPreparer({
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        liveSessionLifecycle: createLifecycle([]),
        prepareRuntime: harness.prepareRuntime,
      })(runtime, ignoreObservationLoss),
    );
    await Effect.runPromise(
      prepared.adapter.resumeSession({
        ...ref,
        resumeMode: "reattach",
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role },
      }),
    );
    await Effect.runPromise(prepared.startForwarding());
    const childRef = { ...ref, externalSessionId: "child" };
    for (const action of ["subagent", "edit"] as const) {
      await harness.emit({
        type: "session_event",
        externalSessionId: ref.externalSessionId,
        event: {
          type: "approval_required",
          externalSessionId: ref.externalSessionId,
          childExternalSessionId: "child",
          parentExternalSessionId: ref.externalSessionId,
          timestamp: "2026-07-16T10:02:00.000Z",
          requestId: `child-${action}`,
          requestType: "permission_grant",
          title: `Approve ${action}`,
          action: { name: action },
          mutation: action === "edit" ? "mutating" : "unknown",
          supportedReplyOutcomes: ["approve_once", "approve_always", "reject"],
        },
      });
      const read = await Effect.runPromise(prepared.adapter.readSnapshot(childRef));
      if (read.type !== "live") throw new Error("Expected a child-owned request");
      const requestId = read.session.pendingApprovals[0]!.requestId;
      const before = harness.approvalReplies.length;
      if (action === "subagent" || role === "build") {
        await Effect.runPromise(
          prepared.adapter.replyApproval({ ...childRef, requestId, outcome: "approve_always" }),
        );
        expect(harness.approvalReplies.at(-1)).toMatchObject({
          ref: childRef,
          nativeRequestId: `child-${action}`,
          outcome: "approve_always",
        });
      } else {
        for (const outcome of ["approve_once", "approve_always"] as const) {
          await expect(
            Effect.runPromise(prepared.adapter.replyApproval({ ...childRef, requestId, outcome })),
          ).rejects.toThrow(`The ${role} role cannot approve`);
        }
        expect(harness.approvalReplies).toHaveLength(before);
        await Effect.runPromise(
          prepared.adapter.replyApproval({ ...childRef, requestId, outcome: "reject" }),
        );
        expect(harness.approvalReplies.at(-1)).toMatchObject({
          ref: childRef,
          nativeRequestId: `child-${action}`,
          outcome: "reject",
        });
      }
    }
    await Effect.runPromise(prepared.discard());
  });
});

describe("OpenCode workflows tool approvals at the host reply boundary", () => {
  const publish = "openducktor_workflows_odt_publish_workflow";
  const editStates = "openducktor_workflows_odt_edit_workflow_states";
  const designer = {
    kind: "repository" as const,
    workspaceId: "repo",
    builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  };
  const subagent: RuntimeSessionScope = {
    kind: "repository",
    workspaceId: "repo",
    subagent: {
      subagentId: "worker",
      binding: {
        native: [{ kind: "opencode", policy: [] }],
        mcpTools: ["odt_get_subagent"],
        rolePolicy: { tools: ["odt_get_subagent"], readOnly: false },
      },
    },
  };
  const cases: [
    string,
    RuntimeSessionScope,
    string,
    { outcome: RuntimeApprovalReplyOutcome; error: string | null },
  ][] = [
    [
      "a workspace session without the designer role",
      { kind: "repository", workspaceId: "repo" },
      editStates,
      { outcome: "approve_once", error: "Only a Workflow designer session can approve" },
    ],
    [
      "a task session",
      { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
      publish,
      { outcome: "approve_once", error: "Only a Workflow designer session can approve" },
    ],
    [
      "a designer session",
      designer,
      publish,
      { outcome: "approve_always", error: "Approve this OpenCode workflow tool once" },
    ],
    ["a designer session", designer, editStates, { outcome: "approve_always", error: null }],
    [
      "a delegated workspace",
      subagent,
      "openducktor_odt_create_task",
      { outcome: "approve_once", error: "cannot approve" },
    ],
    [
      "a delegated workspace",
      subagent,
      "openducktor_odt_get_subagent",
      { outcome: "approve_once", error: null },
    ],
    ["a delegated workspace", subagent, "shell", { outcome: "approve_always", error: "project" }],
  ];
  test.each(cases)("checks %s replies to %s", async (_label, sessionScope, permission, reply) => {
    const harness = createRuntimeHarness();
    const prepared = await Effect.runPromise(
      createOpenCodeLiveSessionAdapterPreparer({
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        liveSessionLifecycle: createLifecycle([]),
        prepareRuntime: harness.prepareRuntime,
      })(runtime, ignoreObservationLoss),
    );
    await Effect.runPromise(
      prepared.adapter.resumeSession({ ...ref, resumeMode: "reattach", sessionScope }),
    );
    await Effect.runPromise(prepared.startForwarding());
    await harness.emit({
      type: "session_event",
      externalSessionId: ref.externalSessionId,
      event: {
        type: "approval_required",
        externalSessionId: ref.externalSessionId,
        timestamp: "2026-07-16T10:02:00.000Z",
        requestId: "native-workflows",
        requestType: "permission_grant",
        title: `Approve ${permission}`,
        action: { name: permission },
        supportedReplyOutcomes: ["approve_once", "approve_always", "reject"],
        mutation: "unknown",
      },
    });
    const read = await Effect.runPromise(prepared.adapter.readSnapshot(ref));
    if (read.type !== "live") throw new Error("Expected an attached session");
    const requestId = read.session.pendingApprovals[0]!.requestId;
    if (sessionScope.subagent)
      expect(read.session.pendingApprovals[0]?.supportedReplyOutcomes).toEqual([
        "approve_once",
        "reject",
      ]);
    const replied = Effect.runPromise(
      prepared.adapter.replyApproval({ ...ref, requestId, outcome: reply.outcome }),
    );
    if (reply.error === null) {
      await replied;
      expect(harness.approvalReplies.at(-1)).toMatchObject({
        nativeRequestId: "native-workflows",
        outcome: reply.outcome,
      });
    } else {
      await expect(replied).rejects.toThrow(reply.error);
      expect(harness.approvalReplies).toEqual([]);
      await Effect.runPromise(
        prepared.adapter.replyApproval({ ...ref, requestId, outcome: "reject" }),
      );
      expect(harness.approvalReplies.at(-1)).toMatchObject({ outcome: "reject" });
    }
    await Effect.runPromise(prepared.discard());
  });
});

describe("OpenCode one-time approvals of Workflow designer approval tools", () => {
  const designer: RuntimeSessionScope = {
    kind: "repository",
    workspaceId: "repo",
    builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  };
  const childRef = { ...ref, externalSessionId: "child" };
  const reviewed = { workflowId: "wf-1" };
  const approvalOf = (runtimeSessionId: string, workflowId = reviewed.workflowId) =>
    ({
      runtimeKind: "opencode",
      runtimeSessionId,
      toolName: "odt_publish_workflow",
      input: { workflowId },
    }) as const;

  /** A designer session with one pending request, and a ledger that logs each step. */
  const setup = async ({
    permission = "openducktor_workflows_odt_publish_workflow",
    child = false,
    replyError,
    input = reviewed,
  }: {
    permission?: string;
    child?: boolean;
    replyError?: Error;
    /** Null: an OpenCode server before 2.0.30 sends no call arguments. */
    input?: { workflowId: string } | null;
  } = {}) => {
    const ledger = createWorkflowDesignerApprovalLedger();
    const steps: string[] = [];
    const harness = createRuntimeHarness({
      onReplyApproval: async () => {
        steps.push("reply");
        if (replyError) throw replyError;
      },
    });
    const prepared = await Effect.runPromise(
      createOpenCodeLiveSessionAdapterPreparer({
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        liveSessionLifecycle: createLifecycle([]),
        prepareRuntime: harness.prepareRuntime,
        designerApprovals: {
          record: (approval) => {
            steps.push(`record ${approval.runtimeSessionId} ${approval.toolName}`);
            return ledger.record(approval);
          },
          endSession: ledger.endSession,
        },
      })(runtime, ignoreObservationLoss),
    );
    await Effect.runPromise(
      prepared.adapter.resumeSession({ ...ref, resumeMode: "reattach", sessionScope: designer }),
    );
    await Effect.runPromise(prepared.startForwarding());
    const event: AgentEvent = {
      type: "approval_required",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-07-16T10:02:00.000Z",
      requestId: "native-workflows",
      requestType: "permission_grant",
      title: `Approve ${permission}`,
      action: { name: permission },
      tool: input ? { name: permission, input } : { name: permission },
      supportedReplyOutcomes: ["approve_once", "approve_always", "reject"],
      mutation: "unknown",
    };
    await harness.emit({
      type: "session_event",
      externalSessionId: ref.externalSessionId,
      event: child
        ? {
            ...event,
            childExternalSessionId: "child",
            parentExternalSessionId: ref.externalSessionId,
          }
        : event,
    });
    const owner = child ? childRef : ref;
    const read = await Effect.runPromise(prepared.adapter.readSnapshot(owner));
    if (read.type !== "live") throw new Error("Expected an attached session");
    const reply = (outcome: RuntimeApprovalReplyOutcome) =>
      Effect.runPromise(
        prepared.adapter.replyApproval({
          ...owner,
          requestId: read.session.pendingApprovals[0]!.requestId,
          outcome,
        }),
      );
    return { ledger, steps, harness, prepared, reply };
  };

  test("records one approval before the reply for the session that owns the request", async () => {
    for (const child of [false, true]) {
      const { ledger, steps, prepared, reply } = await setup({ child });
      const sessionId = child ? childRef.externalSessionId : ref.externalSessionId;

      await reply("approve_once");

      expect(steps).toEqual([`record ${sessionId} odt_publish_workflow`, "reply"]);
      expect(ledger.consume(approvalOf(sessionId, "wf-2"))).toBe(false);
      expect(ledger.consume(approvalOf(sessionId))).toBe(true);
      expect(ledger.consume(approvalOf(sessionId))).toBe(false);
      await Effect.runPromise(prepared.discard());
    }
  });

  test("records nothing for a reject", async () => {
    const { ledger, steps, prepared, reply } = await setup();

    await reply("reject");

    expect(steps).toEqual(["reply"]);
    expect(ledger.consume(approvalOf(ref.externalSessionId))).toBe(false);
    await Effect.runPromise(prepared.discard());
  });

  test("removes the approval when the reply fails", async () => {
    const { ledger, prepared, reply } = await setup({ replyError: new Error("socket closed") });

    await expect(reply("approve_once")).rejects.toThrow("socket closed");

    expect(ledger.consume(approvalOf(ref.externalSessionId))).toBe(false);
    await Effect.runPromise(prepared.discard());
  });

  test("refuses an approve reply without call arguments and sends nothing to OpenCode", async () => {
    const { steps, harness, prepared, reply } = await setup({ input: null });

    await expect(reply("approve_once")).rejects.toThrow(
      "OpenCode sent this workflow approval request without the arguments of the call, so OpenDucktor cannot approve it. Workflow designer sessions need OpenCode 2.0.30 or later.",
    );

    expect(steps).toEqual([]);
    expect(harness.approvalReplies).toEqual([]);
    await reply("reject");
    expect(harness.approvalReplies.at(-1)).toMatchObject({ outcome: "reject" });
    await Effect.runPromise(prepared.discard());
  });

  test("ends the unused approvals of the runtime when its observation resets", async () => {
    for (const child of [false, true]) {
      const { ledger, harness, prepared, reply } = await setup({ child });
      const sessionId = child ? childRef.externalSessionId : ref.externalSessionId;
      // The approval of a session of another OpenCode runtime.
      ledger.record(approvalOf("other-runtime-session"));
      await reply("approve_once");

      await harness.emit({ type: "observation_reset" });

      // A later identical call finds no approval, so the bridge refuses it.
      expect(ledger.consume(approvalOf(sessionId))).toBe(false);
      expect(ledger.consume(approvalOf("other-runtime-session"))).toBe(true);
      await Effect.runPromise(prepared.discard());
    }
  });

  test("records nothing for a tool that needs no approval", async () => {
    const { steps, prepared, reply } = await setup({
      permission: "openducktor_workflows_odt_edit_workflow_states",
    });

    await reply("approve_once");

    expect(steps).toEqual(["reply"]);
    await Effect.runPromise(prepared.discard());
  });

  test.each([
    ["ends an unused approval when the turn ends", "live", false],
    ["keeps the approval on a replayed idle event", "baseline", true],
  ] as const)("%s", async (_label, provenance, kept) => {
    const { ledger, harness, prepared, reply } = await setup();
    await reply("approve_once");

    await harness.emit({
      type: "session_event",
      externalSessionId: ref.externalSessionId,
      provenance,
      event: {
        type: "session_idle",
        externalSessionId: ref.externalSessionId,
        timestamp: "2026-07-16T10:03:00.000Z",
      },
    });

    expect(ledger.consume(approvalOf(ref.externalSessionId))).toBe(kept);
    await Effect.runPromise(prepared.discard());
  });

  test.each(["stopSession", "releaseSession", "releaseRuntime"] as const)(
    "ends an unused approval on %s",
    async (operation) => {
      const { ledger, prepared, reply } = await setup();
      await reply("approve_once");

      await Effect.runPromise(
        operation === "releaseRuntime"
          ? prepared.adapter.releaseRuntime()
          : prepared.adapter[operation](ref),
      );

      expect(ledger.consume(approvalOf(ref.externalSessionId))).toBe(false);
      await Effect.runPromise(prepared.discard());
    },
  );
});
