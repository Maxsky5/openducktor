import { CancelledError, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { toast } from "sonner";
import {
  invalidateCurrentBranchQuery,
  invalidateRepoBranchesQuery,
  loadCurrentBranchFromQuery,
  loadRepoBranchesFromQuery,
} from "@openducktor/frontend-core/queries/git";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import {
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
): Promise<BranchProbeOutcome> => {
  try {
    await invalidateRepoBranchesQuery(queryClient, checkout);
    await loadRepoBranchesFromQuery(queryClient, checkout);
  } catch (error) {
    if (error instanceof CancelledError) {
      return { status: "skipped" };
    }

    return {
      status: "degraded",
      error: classifyBranchProbeError(error, "branch_refresh"),
    };
  }

  return { status: "synced" };
};

export function useWorkspaceBranchProbe({
  activeCheckout,
  isSwitchingWorkspace,
  isLoadingBranches,
  isSwitchingBranch,
  setBranchSyncDegraded,
}: UseWorkspaceBranchProbeArgs): void {
  const queryClient = useQueryClient();
  // The running probe. Only that probe clears it, so a stale probe cannot let a second one start.
  const activeProbeRef = useRef<symbol | null>(null);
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

    activeProbeRef.current = null;
    lastProbeErrorToastAtRef.current = null;
    lastProbeErrorSignatureRef.current = null;
  }, [activeCheckout]);

  const reportBranchProbeError = useCallback((error: BranchProbeError): void => {
    const nowMs = Date.now();
    const errorSignature = branchProbeErrorSignature(error);
    const shouldReport = shouldReportBranchProbeError({
      nowMs,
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

  const probeExternalBranchChange = useCallback(
    async (checkout: WorkspaceCheckoutRef): Promise<BranchProbeOutcome> => {
      if (
        !shouldProbeExternalBranchChange({
          ...probeGatesRef.current,
          isSyncInFlight: activeProbeRef.current !== null,
        })
      ) {
        return { status: "skipped" };
      }

      const probe = Symbol("branch probe");
      activeProbeRef.current = probe;
      try {
        await invalidateCurrentBranchQuery(queryClient, checkout);

        await loadCurrentBranchFromQuery(queryClient, checkout);
        if (activeCheckoutRef.current !== checkout) {
          return { status: "skipped" };
        }

        return refreshBranchListForProbe(queryClient, checkout);
      } catch (error) {
        if (error instanceof CancelledError) {
          return { status: "skipped" };
        }

        return {
          status: "degraded",
          error: classifyBranchProbeError(error, "current_branch_probe"),
        };
      } finally {
        if (activeProbeRef.current === probe) {
          activeProbeRef.current = null;
        }
      }
    },
    [queryClient],
  );

  const syncExternalBranchChange = useCallback(async (): Promise<void> => {
    const checkout = activeCheckoutRef.current;
    if (!checkout) {
      return;
    }

    const outcome = await probeExternalBranchChange(checkout);

    if (activeCheckoutRef.current !== checkout) {
      return;
    }

    if (outcome.status === "degraded") {
      setBranchSyncDegraded(checkout.workspaceId, true);
      reportBranchProbeError(outcome.error);
      return;
    }

    if (outcome.status === "synced") {
      setBranchSyncDegraded(checkout.workspaceId, false);
    }
  }, [probeExternalBranchChange, reportBranchProbeError, setBranchSyncDegraded]);

  useEffect(() => {
    if (!activeCheckout) {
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
