import { describe, expect, test } from "bun:test";
import { WorkspaceTextFileWriteError } from "../../application/filesystem/workspace-text-file-service";
import { WORKFLOW_DRAFT_STALE_REASON, WORKFLOW_NOT_FOUND_REASON } from "@openducktor/contracts";
import {
  HOST_ERRORS,
  HostOperationError,
  HostValidationError,
  keepOrWrap,
  RunnerOperationError,
} from "../../effect/host-errors";
import {
  hostErrorDetailsFromError,
  hostErrorResponse,
  hostInvokeFailureFromError,
} from "./host-invoke-failure";

describe("hostErrorDetailsFromError", () => {
  test("sends only the validation details that clients act on", () => {
    const stale = { reason: WORKFLOW_DRAFT_STALE_REASON, currentDraftUpdatedAtMs: 3 };
    const missing = { reason: WORKFLOW_NOT_FOUND_REASON };
    expect(
      hostErrorDetailsFromError(new HostValidationError({ message: "Stale.", details: stale })),
    ).toEqual(stale);
    expect(
      hostErrorDetailsFromError(new HostValidationError({ message: "Gone.", details: missing })),
    ).toEqual(missing);
    expect(
      hostErrorDetailsFromError(
        new HostValidationError({ message: "Bad.", details: { command: "workflow_draft_save" } }),
      ),
    ).toBeUndefined();
    expect(hostErrorDetailsFromError(new Error("Other."))).toBeUndefined();
  });
});

describe("hostInvokeFailureFromError", () => {
  test("preserves stop confirmation but does not classify other validation failures as confirmations", () => {
    expect(
      hostInvokeFailureFromError(
        new HostValidationError({ message: "Confirm stop", field: "confirmStop" }),
      ),
    ).toEqual({ kind: "workspace_session_confirmation", field: "confirmStop" });
    for (const field of ["confirmUncommittedChanges", "otherField"]) {
      expect(
        hostInvokeFailureFromError(new HostValidationError({ message: "Invalid input", field })),
      ).toBeUndefined();
    }
  });
  test.each(["worktree.name", "worktree.branchName"])("preserves validation for %s", (field) => {
    expect(
      hostInvokeFailureFromError(
        new HostValidationError({ message: "Choose another value.", field }),
      ),
    ).toEqual({ kind: "workspace_session_validation", field });
  });
  test("preserves structured workspace text file write failures", () => {
    expect(
      hostInvokeFailureFromError(
        new WorkspaceTextFileWriteError({
          message: "The file changed after it was loaded.",
          failure: {
            code: "stale_revision",
            message: "The file changed after it was loaded.",
            rootPath: "/repo",
            relativePath: "file.txt",
          },
        }),
      ),
    ).toEqual({
      kind: "workspace_text_file_write",
      workspaceTextFileWriteFailure: {
        code: "stale_revision",
        message: "The file changed after it was loaded.",
        rootPath: "/repo",
        relativePath: "file.txt",
      },
    });
  });
});

describe("hostErrorResponse", () => {
  const response = {
    message: "The worktree is gone.",
    failure: { kind: "workflow_intent_rejected" as const },
    details: { reason: WORKFLOW_NOT_FOUND_REASON },
  };
  const runnerFailure = new RunnerOperationError({
    operation: "git_get_branches",
    message: response.message,
    response,
  });

  test("gives the client the error response of a runner failure unchanged", () => {
    expect(hostErrorResponse(runnerFailure)).toEqual(response);
    expect(hostInvokeFailureFromError(runnerFailure)).toEqual(response.failure);
  });

  test("keeps the runner response after a port wraps the runner failure", () => {
    const wrapped = keepOrWrap(HOST_ERRORS)("git_get_branches", runnerFailure);

    expect(wrapped).toBeInstanceOf(HostOperationError);
    expect(wrapped.cause).toBe(runnerFailure);
    expect(hostErrorResponse(wrapped)).toEqual(response);
    expect(hostInvokeFailureFromError(wrapped)).toEqual(response.failure);
  });

  test("keeps a typed error of the port unchanged", () => {
    const invalid = new HostValidationError({ message: "Bad branch." });

    expect(keepOrWrap([HostValidationError])("git_get_branches", invalid)).toBe(invalid);
    expect(hostErrorResponse(invalid)).toEqual({ message: "Bad branch." });
  });
});
