import { describe, expect, test } from "bun:test";
import { createWorkflowDesignerApprovalLedger } from "./designer-approval-ledger";

const session = { runtimeKind: "opencode", runtimeSessionId: "ses_designer" } as const;
const deleteRole = (roleId: string) =>
  ({ ...session, toolName: "odt_delete_role", input: { roleId } }) as const;

describe("Workflow designer approval ledger", () => {
  test("gives one call for each approval, also for identical parallel approvals", () => {
    const ledger = createWorkflowDesignerApprovalLedger();
    ledger.record(deleteRole("reviewer"));
    ledger.record(deleteRole("reviewer"));

    expect([
      ledger.consume(deleteRole("reviewer")),
      ledger.consume(deleteRole("reviewer")),
      ledger.consume(deleteRole("reviewer")),
    ]).toEqual([true, true, false]);
  });

  test("runs only the call with the reviewed tool and arguments", () => {
    const ledger = createWorkflowDesignerApprovalLedger();
    ledger.record(deleteRole("reviewer"));
    ledger.record({ ...session, toolName: "odt_publish_workflow", input: { workflowId: "wf" } });

    expect(ledger.consume(deleteRole("planner"))).toBe(false);
    expect(ledger.consume({ ...deleteRole("reviewer"), runtimeSessionId: "ses_other" })).toBe(
      false,
    );
    expect(
      ledger.consume({ ...session, toolName: "odt_delete_workflow", input: { workflowId: "wf" } }),
    ).toBe(false);
    expect(ledger.consume(deleteRole("reviewer"))).toBe(true);
  });

  test("compares the arguments in the form of the tool schema, in any key order", () => {
    const ledger = createWorkflowDesignerApprovalLedger();
    ledger.record({
      ...session,
      toolName: "odt_set_workflow_availability",
      input: {
        makeDefault: true,
        availability: { workspaceIds: ["a", "b"], mode: "only" },
        workflowId: "wf",
      },
    });
    ledger.record({
      ...session,
      toolName: "odt_publish_workflow",
      input: { moveTasks: [{ taskId: "t1", workspaceId: "w1" }], workflowId: "wf" },
    });

    expect(
      ledger.consume({
        ...session,
        toolName: "odt_set_workflow_availability",
        input: {
          workflowId: "wf",
          availability: { mode: "only", workspaceIds: ["b", "a"] },
          makeDefault: true,
        },
      }),
    ).toBe(false);
    expect(
      ledger.consume({
        ...session,
        toolName: "odt_set_workflow_availability",
        input: {
          workflowId: "wf",
          availability: { mode: "only", workspaceIds: ["a", "b"] },
          makeDefault: true,
        },
      }),
    ).toBe(true);
    expect(
      ledger.consume({
        ...session,
        toolName: "odt_publish_workflow",
        input: { workflowId: "wf", moveTasks: [{ workspaceId: "w1", taskId: "t1" }] },
      }),
    ).toBe(true);
  });

  test("records nothing for arguments that the tool rejects", () => {
    const ledger = createWorkflowDesignerApprovalLedger();
    // An unknown field must not drop out, or the approval of a broader input would let the
    // narrower call run.
    ledger.record({ ...deleteRole("reviewer"), input: { roleId: "reviewer", x: 1 } });
    ledger.record({ ...deleteRole("reviewer"), input: {} });

    expect(ledger.consume(deleteRole("reviewer"))).toBe(false);
  });

  test("removes only the approval of a failed reply", () => {
    const ledger = createWorkflowDesignerApprovalLedger();
    ledger.record(deleteRole("reviewer"));
    const remove = ledger.record(deleteRole("reviewer"));

    remove();

    expect([
      ledger.consume(deleteRole("reviewer")),
      ledger.consume(deleteRole("reviewer")),
    ]).toEqual([true, false]);
  });

  test("ends the unused approvals of one session only", () => {
    const ledger = createWorkflowDesignerApprovalLedger();
    const other = { ...deleteRole("reviewer"), runtimeSessionId: "ses_other" };
    ledger.record(deleteRole("reviewer"));
    ledger.record(deleteRole("planner"));
    ledger.record(other);

    ledger.endSession(session);

    expect(ledger.consume(deleteRole("reviewer"))).toBe(false);
    expect(ledger.consume(deleteRole("planner"))).toBe(false);
    expect(ledger.consume(other)).toBe(true);
  });
});
