import { describe, expect, test } from "bun:test";
import { WorkspaceTextFileWriteError } from "../../application/filesystem/workspace-text-file-service";
import { WORKFLOW_DRAFT_STALE_REASON, WORKFLOW_NOT_FOUND_REASON } from "@openducktor/contracts";
import { HostValidationError } from "../../effect/host-errors";
import { hostErrorDetailsFromError, hostInvokeFailureFromError } from "./host-invoke-failure";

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
