import { formatRuntimeProfileAuthErrorMessage } from "../../domain/runtimes/runtime-profile-launch-fields";
import { findInCauseChain } from "../../effect/host-errors";

const HTTP_STATUS_INFO_KEYS = new Set([
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "responseTooManyFailedAttempts",
]);

const hasUnauthorizedInfo = (cause: unknown): boolean => {
  if (cause === "unauthorized") return true;
  if (!(cause instanceof Object)) return false;
  return Object.entries(cause).some(
    ([key, value]) =>
      HTTP_STATUS_INFO_KEYS.has(key) &&
      value instanceof Object &&
      "httpStatusCode" in value &&
      value.httpStatusCode === 401,
  );
};

const hasUnauthorizedPayload = (cause: unknown): boolean => {
  if (!(cause instanceof Object)) return false;
  if ("status" in cause && cause.status === 401) return true;
  if ("httpStatusCode" in cause && cause.httpStatusCode === 401) return true;
  return "codexErrorInfo" in cause && hasUnauthorizedInfo(cause.codexErrorInfo);
};

/**
 * Checks whether an error carries a structured Codex unauthorized signal (`codexErrorInfo:
 * "unauthorized"` or HTTP 401 on a Codex error payload).
 */
export const isCodexUnauthorizedCause = (cause: unknown): boolean =>
  findInCauseChain(
    cause,
    (link): link is object =>
      hasUnauthorizedPayload(link) ||
      (link instanceof Object && "data" in link && hasUnauthorizedPayload(link.data)),
  ) !== null;

export const formatCodexAuthErrorMessage = (
  profileLabel: string,
  loginFolder: string | null,
  detail?: string | null,
): string => formatRuntimeProfileAuthErrorMessage("codex", profileLabel, loginFolder, detail);
