import { describe, expect, test } from "bun:test";
import type { GitCurrentBranch } from "@openducktor/contracts";
import {
  BRANCH_PROBE_ERROR_TOAST_THROTTLE_MS,
  branchProbeErrorSignature,
  classifyBranchProbeError,
  shouldProbeExternalBranchChange,
  shouldReportBranchProbeError,
  shouldResetBranchStateForWorkspaceChange,
  shouldSkipBranchSwitch,
} from "./workspace-operations-model";

const branch = (
  name: string | undefined,
  detached = false,
  revision?: string,
): GitCurrentBranch => ({
  name,
  detached,
  revision,
});

describe("workspace-operations-model", () => {
  test("checks probe preconditions", () => {
    expect(
      shouldProbeExternalBranchChange({
        activeCheckoutWorkspaceId: "workspace-1",
        isSwitchingWorkspace: false,
        isSwitchingBranch: false,
        isLoadingBranches: false,
        isSyncInFlight: false,
      }),
    ).toBe(true);

    expect(
      shouldProbeExternalBranchChange({
        activeCheckoutWorkspaceId: "workspace-1",
        isSwitchingWorkspace: true,
        isSwitchingBranch: false,
        isLoadingBranches: false,
        isSyncInFlight: false,
      }),
    ).toBe(false);
  });

  test("does not reset branch state for initial persisted workspace hydration", () => {
    expect(shouldResetBranchStateForWorkspaceChange(null, "workspace-1")).toBe(false);
    expect(shouldResetBranchStateForWorkspaceChange(null, null)).toBe(false);
  });

  test("resets branch state for real workspace transitions", () => {
    expect(shouldResetBranchStateForWorkspaceChange("workspace-a", "workspace-b")).toBe(true);
    expect(shouldResetBranchStateForWorkspaceChange("workspace-a", null)).toBe(true);
    expect(shouldResetBranchStateForWorkspaceChange("workspace-a", "workspace-a")).toBe(false);
  });

  test("skips no-op branch switch when already attached", () => {
    expect(shouldSkipBranchSwitch(branch("main", false), "main")).toBe(true);
    expect(shouldSkipBranchSwitch(branch("main", true), "main")).toBe(false);
  });

  test("classifies branch probe errors with typed code and stage", () => {
    const authorization = classifyBranchProbeError(
      new Error("Permission denied for workspace repository"),
      "current_branch_probe",
    );
    expect(authorization.code).toBe("authorization_failed");
    expect(authorization.stage).toBe("current_branch_probe");

    const gitFailure = classifyBranchProbeError("git rev-parse failed", "branch_refresh");
    expect(gitFailure.code).toBe("git_command_failed");
    expect(gitFailure.stage).toBe("branch_refresh");

    const runtimeUnavailable = classifyBranchProbeError(
      new Error("Host runtime not available. Run inside a supported shell."),
      "current_branch_probe",
    );
    expect(runtimeUnavailable.code).toBe("runtime_unavailable");

    const structuredAuthorization = classifyBranchProbeError(
      {
        code: "GIT_COMMAND_UNAUTHORIZED",
        message: "Command failed",
      },
      "branch_refresh",
    );
    expect(structuredAuthorization.code).toBe("authorization_failed");

    type CyclicBranchProbeError = { code: string; self?: CyclicBranchProbeError };
    const cyclicCause: CyclicBranchProbeError = {
      code: "GIT_COMMAND_UNAUTHORIZED",
    };
    cyclicCause.self = cyclicCause;
    expect(classifyBranchProbeError(cyclicCause, "branch_refresh").code).toBe(
      "authorization_failed",
    );
    expect(
      classifyBranchProbeError(
        { code: "GIT_COMMAND_FAILED", retry: () => undefined },
        "branch_refresh",
      ).code,
    ).toBe("git_command_failed");
  });

  test("reports probe failures when stage/code signature changes or throttle interval elapses", () => {
    const initialError = classifyBranchProbeError(
      new Error("git fetch failed on origin/main"),
      "current_branch_probe",
    );
    const initialSignature = branchProbeErrorSignature(initialError);
    const sameClassDifferentMessageSignature = branchProbeErrorSignature(
      classifyBranchProbeError(
        new Error("git fetch failed on origin/develop"),
        "current_branch_probe",
      ),
    );
    const changedStageSignature = branchProbeErrorSignature(
      classifyBranchProbeError(new Error("git fetch failed"), "branch_refresh"),
    );

    expect(
      shouldReportBranchProbeError({
        nowMs: 1000,
        throttleMs: BRANCH_PROBE_ERROR_TOAST_THROTTLE_MS,
        errorSignature: initialSignature,
        lastReportedAtMs: null,
        lastReportedSignature: null,
      }),
    ).toBe(true);

    expect(
      shouldReportBranchProbeError({
        nowMs: 5000,
        throttleMs: BRANCH_PROBE_ERROR_TOAST_THROTTLE_MS,
        errorSignature: sameClassDifferentMessageSignature,
        lastReportedAtMs: 1000,
        lastReportedSignature: initialSignature,
      }),
    ).toBe(false);

    expect(
      shouldReportBranchProbeError({
        nowMs: 7000,
        throttleMs: BRANCH_PROBE_ERROR_TOAST_THROTTLE_MS,
        errorSignature: changedStageSignature,
        lastReportedAtMs: 1000,
        lastReportedSignature: initialSignature,
      }),
    ).toBe(true);
  });
});
