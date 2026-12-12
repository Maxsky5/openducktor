import { CancelledError, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  invalidateCurrentBranchQuery,
  invalidateRepoBranchesQuery,
  loadCurrentBranchFromQuery,
  loadRepoBranchesFromQuery,
} from "@openducktor/frontend-core/queries/git";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { createProbeGateController } from "./workspace-branch-probe-gate";
import {
  BRANCH_PROBE_ERROR_TOAST_THROTTLE_MS,
  type BranchProbeError,
  type BranchProbeOutcome,
  branchProbeErrorSignature,
  classifyBranchProbeError,
  shouldProbeExternalBranchChange,
  shouldReportBranchProbeError,
} from "./workspace-operations-model";

type UseWorkspaceBranchProbeArgs = {
  /** The checkout of the active workspace, or null when it has none on this computer. */
  activeCheckout: WorkspaceCheckoutRef | null;
  isSwitchingWorkspace: boolean;
  isLoadingBranches: boolean;
  isSwitchingBranch: boolean;
  setBranchSyncDegraded: (workspaceId: string, value: boolean) => void;
};

type ProbeGates = {
  isSwitchingWorkspace: boolean;
  isLoadingBranches: boolean;
  isSwitchingBranch: boolean;
};

const refreshBranchListForProbe = async (
  queryClient: QueryClient,
  checkout: WorkspaceCheckoutRef,
  isRepoActive: () => boolean,
): Promise<BranchProbeOutcome> => {
  try {
    await invalidateRepoBranchesQuery(queryClient, checkout);
    await loadRepoBranchesFromQuery(queryClient, checkout);
  } catch (error) {
    if (error instanceof CancelledError || !isRepoActive()) {
      return { status: "skipped" };
    }

    return {
      status: "degraded",
      error: classifyBranchProbeError(error, "branch_refresh"),
    };
  }

  return isRepoActive() ? { status: "synced" } : { status: "skipped" };
};

export function useWorkspaceBranchProbe({
  activeCheckout,
  isSwitchingWorkspace,
  isLoadingBranches,
  isSwitchingBranch,
  setBranchSyncDegraded,
}: UseWorkspaceBranchProbeArgs): void {
  const queryClient = useQueryClient();
  const [probeGate] = useState(createProbeGateController);
  const lastProbeErrorToastAtRef = useRef<number | null>(null);
  const lastProbeErrorSignatureRef = useRef<string | null>(null);
  const activeCheckoutRef = useRef(activeCheckout);
  const probeGatesRef = useRef<ProbeGates>({
    isSwitchingWorkspace,
    isLoadingBranches,
    isSwitchingBranch,
  });

  useLayoutEffect(() => {
    probeGatesRef.current = {
      isSwitchingWorkspace,
      isLoadingBranches,
      isSwitchingBranch,
    };
  }, [isLoadingBranches, isSwitchingBranch, isSwitchingWorkspace]);

  useLayoutEffect(() => {
    const previousCheckout = activeCheckoutRef.current;
    activeCheckoutRef.current = activeCheckout;

    if (previousCheckout === activeCheckout) {
      return;
    }

    probeGate.reset();
    lastProbeErrorToastAtRef.current = null;
    lastProbeErrorSignatureRef.current = null;
  }, [activeCheckout, probeGate]);

  const reportBranchProbeError = useCallback((error: BranchProbeError): void => {
    const nowMs = Date.now();
    const errorSignature = branchProbeErrorSignature(error);
    const shouldReport = shouldReportBranchProbeError({
      nowMs,
      throttleMs: BRANCH_PROBE_ERROR_TOAST_THROTTLE_MS,
      errorSignature,
      lastReportedAtMs: lastProbeErrorToastAtRef.current,
      lastReportedSignature: lastProbeErrorSignatureRef.current,
    });

    if (!shouldReport) {
      return;
    }

    lastProbeErrorToastAtRef.current = nowMs;
    lastProbeErrorSignatureRef.current = errorSignature;

    toast.error("Branch sync probe degraded", {
      description: `[${error.stage}] ${error.message}`,
    });
  }, []);

  const probeExternalBranchChange = useCallback(async (): Promise<BranchProbeOutcome> => {
    const checkout = activeCheckoutRef.current;

    if (!checkout) {
      return { status: "skipped" };
    }

    if (
      !shouldProbeExternalBranchChange({
        activeCheckoutWorkspaceId: checkout.workspaceId,
        isSwitchingWorkspace: probeGatesRef.current.isSwitchingWorkspace,
        isSwitchingBranch: probeGatesRef.current.isSwitchingBranch,
        isLoadingBranches: probeGatesRef.current.isLoadingBranches,
        isSyncInFlight: probeGate.isInFlight(),
      })
    ) {
      return { status: "skipped" };
    }

    const probeToken = probeGate.begin();
    try {
      await invalidateCurrentBranchQuery(queryClient, checkout);

      await loadCurrentBranchFromQuery(queryClient, checkout);
      if (activeCheckoutRef.current !== checkout) {
        return { status: "skipped" };
      }

      return refreshBranchListForProbe(
        queryClient,
        checkout,
        () => activeCheckoutRef.current === checkout,
      );
    } catch (error) {
      if (error instanceof CancelledError) {
        return { status: "skipped" };
      }

      if (activeCheckoutRef.current !== checkout) {
        return { status: "skipped" };
      }

      return {
        status: "degraded",
        error: classifyBranchProbeError(error, "current_branch_probe"),
      };
    } finally {
      probeGate.finish(probeToken);
    }
  }, [probeGate, queryClient]);

  const syncExternalBranchChange = useCallback(async (): Promise<void> => {
    const checkout = activeCheckoutRef.current;
    if (!checkout) {
      return;
    }

    const outcome = await probeExternalBranchChange();

    if (activeCheckoutRef.current !== checkout) {
      return;
    }

    if (outcome.status === "degraded") {
      setBranchSyncDegraded(checkout.workspaceId, true);
      reportBranchProbeError(outcome.error);
      return;
    }

    if (outcome.status === "synced" || outcome.status === "unchanged") {
      setBranchSyncDegraded(checkout.workspaceId, false);
    }
  }, [probeExternalBranchChange, reportBranchProbeError, setBranchSyncDegraded]);

  useEffect(() => {
    if (!activeCheckout || globalThis.window === undefined || globalThis.document === undefined) {
      return;
    }

    const handleFocus = (): void => {
      void syncExternalBranchChange();
    };

    const handleVisibilityChange = (): void => {
      if (document.visibilityState === "visible") {
        void syncExternalBranchChange();
      }
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [activeCheckout, syncExternalBranchChange]);
}
