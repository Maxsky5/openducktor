import { useMemo } from "react";
import { buildDiagnosticsToastIssues } from "@openducktor/frontend-core/diagnostics/check-diagnostics";
import {
  type DiagnosticsChecks,
  useDiagnosticsChecks,
  type UseDiagnosticsChecksArgs,
} from "@openducktor/frontend-core/diagnostics/use-diagnostics-checks";
import { useDiagnosticsToasts } from "./use-check-diagnostics-effects";

/** The shared host checks, plus desktop toasts for the failures they report. */
export function useChecks(args: UseDiagnosticsChecksArgs): DiagnosticsChecks {
  const checks = useDiagnosticsChecks(args);
  const { activeWorkspace } = args;
  const { pathCheck, gitCheck, taskStoreCheck } = checks;
  const diagnosticsToastIssues = useMemo(
    () =>
      buildDiagnosticsToastIssues({
        activeWorkspace,
        pathCheck,
        gitCheck,
        taskStoreCheck,
      }),
    [activeWorkspace, pathCheck, gitCheck, taskStoreCheck],
  );
  useDiagnosticsToasts(diagnosticsToastIssues);
  return checks;
}
