import type {
  AppUpdateCheckInitiator,
  AppUpdateError,
  AppUpdateErrorCode,
  AppUpdateOperation,
  AppUpdateState,
} from "@openducktor/contracts";

type DisabledAppUpdateState = Extract<AppUpdateState, { status: "disabled" }>;
type DownloadingAppUpdateState = Extract<AppUpdateState, { status: "downloading" }>;
type DownloadedAppUpdateState = Extract<AppUpdateState, { status: "downloaded" }>;
type ErrorAppUpdateState = Extract<AppUpdateState, { status: "error" }>;
type AppUpdateStateWithAvailableVersion = AppUpdateState & { availableVersion: string };

const availableVersionFromState = (state: AppUpdateState | undefined): string | undefined =>
  state && "availableVersion" in state ? state.availableVersion : undefined;

const checkInitiatorFromState = (state: AppUpdateState): AppUpdateCheckInitiator | undefined =>
  "checkInitiator" in state ? state.checkInitiator : undefined;

export const checkedAtFromState = (state: AppUpdateState | undefined): string | undefined =>
  state && "checkedAt" in state ? state.checkedAt : undefined;

/** The check that led to a state, for the next state. */
const checkContext = (
  state: AppUpdateState,
): Pick<ErrorAppUpdateState, "checkInitiator" | "checkedAt"> => {
  const context: Pick<ErrorAppUpdateState, "checkInitiator" | "checkedAt"> = {};
  const checkInitiator = checkInitiatorFromState(state);
  if (checkInitiator) {
    context.checkInitiator = checkInitiator;
  }
  const checkedAt = checkedAtFromState(state);
  if (checkedAt) {
    context.checkedAt = checkedAt;
  }
  return context;
};

const errorCauseName = (cause: unknown): string | undefined =>
  cause instanceof Error ? cause.name : undefined;

export const createUpdateError = ({
  cause,
  code,
  message,
  operation,
}: {
  cause?: unknown;
  code: AppUpdateErrorCode;
  message: string;
  operation: AppUpdateOperation;
}): AppUpdateError => {
  const causeName = errorCauseName(cause);
  const error: AppUpdateError = {
    code,
    message,
    operation,
  };
  if (causeName) {
    error.causeName = causeName;
  }
  return error;
};

export const createDisabledUpdateState = ({
  code,
  currentVersion,
  reason,
}: {
  code: AppUpdateErrorCode;
  currentVersion: string;
  reason: string;
}): DisabledAppUpdateState => ({
  status: "disabled",
  currentVersion,
  disabledCode: code,
  disabledReason: reason,
});

export const markManualCheck = (
  state: DisabledAppUpdateState | ErrorAppUpdateState,
  initiator: AppUpdateCheckInitiator,
  checkedAt: string,
): AppUpdateState => ({
  ...state,
  checkInitiator: initiator,
  checkedAt,
});

export const markChecking = ({
  currentVersion,
  initiator,
  previousState,
}: {
  currentVersion: string;
  initiator: AppUpdateCheckInitiator;
  previousState?: AppUpdateState;
}): AppUpdateState => {
  const state: Extract<AppUpdateState, { status: "checking" }> = {
    status: "checking",
    currentVersion,
    checkInitiator: initiator,
  };
  const availableVersion = availableVersionFromState(previousState);
  if (availableVersion) {
    state.availableVersion = availableVersion;
  }
  const checkedAt = checkedAtFromState(previousState);
  if (checkedAt) {
    state.checkedAt = checkedAt;
  }
  return state;
};

export const markAvailable = ({
  availableVersion,
  checkedAt,
  currentVersion,
  previousState,
}: {
  availableVersion: string;
  checkedAt: string;
  currentVersion: string;
  previousState: AppUpdateState;
}): Extract<AppUpdateState, { status: "available" }> => ({
  ...checkContext(previousState),
  status: "available",
  currentVersion,
  availableVersion,
  checkedAt,
});

export const markUpToDate = ({
  checkedAt,
  currentVersion,
  previousState,
}: {
  checkedAt: string;
  currentVersion: string;
  previousState: AppUpdateState;
}): AppUpdateState => ({
  ...checkContext(previousState),
  status: "upToDate",
  currentVersion,
  checkedAt,
});

const clampProgressPercent = (percent: number): number => Math.max(0, Math.min(100, percent));

export const markDownloading = ({
  availableVersion,
  currentVersion,
  previousState,
}: {
  availableVersion: string;
  currentVersion: string;
  previousState: AppUpdateStateWithAvailableVersion;
}): AppUpdateState => ({
  ...checkContext(previousState),
  status: "downloading",
  currentVersion,
  availableVersion,
  progressPercent: 0,
});

export const markDownloadProgress = ({
  currentVersion,
  percent,
  previousState,
}: {
  currentVersion: string;
  percent: number;
  previousState: DownloadingAppUpdateState;
}): AppUpdateState => ({
  ...checkContext(previousState),
  status: "downloading",
  currentVersion,
  availableVersion: previousState.availableVersion,
  progressPercent: clampProgressPercent(percent),
});

export const markDownloaded = ({
  availableVersion,
  currentVersion,
  previousState,
}: {
  availableVersion: string;
  currentVersion: string;
  previousState: AppUpdateStateWithAvailableVersion;
}): AppUpdateState => ({
  ...checkContext(previousState),
  status: "downloaded",
  currentVersion,
  availableVersion,
  progressPercent: 100,
});

export const markDownloadedInstallRequested = (
  previousState: DownloadedAppUpdateState,
): AppUpdateState => {
  const {
    error: _error,
    installRequested: _installRequested,
    installRetryDisabled: _installRetryDisabled,
    ...installState
  } = previousState;
  return {
    ...installState,
    installRequested: true,
  };
};

export const updateErrorCodeForOperation = (
  operation: AppUpdateOperation,
): "check_failed" | "download_failed" | "install_failed" => {
  if (operation === "download") {
    return "download_failed";
  }
  if (operation === "install") {
    return "install_failed";
  }
  return "check_failed";
};

export const markUpdateError = ({
  checkedAt,
  code,
  cause,
  currentVersion,
  message,
  operation,
  previousState,
}: {
  checkedAt?: string | undefined;
  code: AppUpdateErrorCode;
  cause?: unknown;
  currentVersion: string;
  message: string;
  operation: AppUpdateOperation;
  previousState: AppUpdateState;
}): AppUpdateState => {
  const availableVersion = availableVersionFromState(previousState);
  const checkInitiator = checkInitiatorFromState(previousState);
  const state: Extract<AppUpdateState, { status: "error" }> = {
    status: "error",
    currentVersion,
    error: createUpdateError({ cause, code, message, operation }),
  };
  if (availableVersion) {
    state.availableVersion = availableVersion;
  }
  if (checkInitiator) {
    state.checkInitiator = checkInitiator;
  }
  if (checkedAt) {
    state.checkedAt = checkedAt;
  }
  return state;
};

export const markDownloadedInstallError = ({
  cause,
  message,
  previousState,
}: {
  cause?: unknown;
  message: string;
  previousState: DownloadedAppUpdateState;
}): AppUpdateState => {
  const {
    installRequested: _installRequested,
    installRetryDisabled: _installRetryDisabled,
    ...retryableState
  } = previousState;
  return {
    ...retryableState,
    error: createUpdateError({
      cause,
      code: "install_failed",
      message,
      operation: "install",
    }),
  };
};

export const markDownloadedInstallRetryDisabled = ({
  cause,
  code,
  message,
  previousState,
}: {
  cause?: unknown;
  code: AppUpdateErrorCode;
  message: string;
  previousState: DownloadedAppUpdateState;
}): AppUpdateState => {
  const { installRequested: _installRequested, ...terminalState } = previousState;
  return {
    ...terminalState,
    installRetryDisabled: true,
    error: createUpdateError({
      cause,
      code,
      message,
      operation: "install",
    }),
  };
};
