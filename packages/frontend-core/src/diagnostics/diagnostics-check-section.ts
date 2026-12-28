import type { RuntimeDescriptor, RuntimeKind } from "@openducktor/contracts";
import { formatDateTime } from "../lib/date-time";
import type { DiagnosticsFailureKind, ObservedCheck } from "../types/diagnostics";
import type {
  DiagnosticsCheckBase,
  DiagnosticsCheckModel,
  DiagnosticsStatus,
} from "./diagnostics-panel-model";

export const LOADING_STATUS: DiagnosticsStatus = { health: "loading", label: "Checking" };
export const UNAVAILABLE_STATUS: DiagnosticsStatus = { health: "neutral", label: "Unavailable" };

/**
 * A check from its latest read. Without a live host connection, every read fails, so a read failure
 * says nothing about the host. The check then shows its last result, and the overview says once
 * that these results can be out of date.
 */
export const buildObservedCheck = <T>(
  check: DiagnosticsCheckBase,
  read: ObservedCheck<T>,
  connectionLive: boolean,
  fromData: (data: T) => Pick<DiagnosticsCheckModel, "status" | "errors">,
): DiagnosticsCheckModel => {
  if (read.error !== null && connectionLive) {
    // A failed refresh controls the check. A retained result shows only as an earlier result.
    return {
      ...check,
      status: refreshFailureStatus(read.failureKind),
      notice:
        read.data === null || read.observedAt === null
          ? null
          : earlierResultNotice(read.observedAt),
      errors: [refreshFailureMessage(check.title, read.error)],
    };
  }
  if (read.data === null) {
    const status = connectionLive ? LOADING_STATUS : UNAVAILABLE_STATUS;
    return { ...check, status, notice: null, errors: [] };
  }
  return { ...check, ...fromData(read.data), notice: null };
};

const refreshFailureStatus = (failureKind: DiagnosticsFailureKind): DiagnosticsStatus => ({
  health: "failed",
  label: failureKind === "timeout" ? "Timed out" : "Check unavailable",
});

export const refreshFailureMessage = (checkTitle: string, error: string): string =>
  `${checkTitle} check could not be read: ${error} Select Refresh to try again.`;

const earlierResultNotice = (observedAt: string): string =>
  `Showing the result from ${formatDateTime(observedAt)}. It may be out of date.`;

export const runtimeLabel = (runtimeDefinitions: RuntimeDescriptor[], kind: RuntimeKind): string =>
  runtimeDefinitions.find((definition) => definition.kind === kind)?.label ?? kind;
