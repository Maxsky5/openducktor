import {
  type AppUpdateError,
  type AppUpdateOperation,
  type AppUpdateState,
  canDownloadAppUpdate,
} from "@openducktor/contracts";

type AppUpdateBadgeVariant = "default" | "secondary" | "outline" | "success" | "warning" | "danger";

export type AppUpdateStatusDisplay = {
  badgeVariant: AppUpdateBadgeVariant;
  description?: string;
  label: string;
};

export const appUpdateErrorPanelClassName =
  "max-h-40 overflow-y-auto break-words whitespace-pre-wrap rounded-md border border-destructive/30 bg-destructive-surface/60 px-3 py-2 text-xs text-destructive-surface-foreground";
export const getAppUpdateAvailableVersion = (state: AppUpdateState): string | undefined =>
  "availableVersion" in state ? state.availableVersion : undefined;

const getAppUpdateCheckedAt = (state: AppUpdateState): string | undefined =>
  "checkedAt" in state ? state.checkedAt : undefined;

const getAppUpdateDisabledReason = (state: AppUpdateState): string | undefined =>
  "disabledReason" in state ? state.disabledReason : undefined;

export const getAppUpdateError = (state: AppUpdateState): AppUpdateError | undefined =>
  "error" in state ? state.error : undefined;

export const isMenuUpdateCheckState = (state: AppUpdateState): boolean =>
  "checkInitiator" in state && state.checkInitiator === "menu";

export const isActionableUpdateError = (state: AppUpdateState): boolean =>
  state.status === "error" && (canDownloadAppUpdate(state) || state.error.operation === "install");

export const requiresManualAppUpdate = (state: AppUpdateState): boolean =>
  state.status === "downloaded" &&
  state.installRetryDisabled === true &&
  state.error?.code === "incompatible_app_signature";

const ERROR_STATUS_DESCRIPTIONS = {
  initialize: "OpenDucktor could not initialize the updater.",
  check: "OpenDucktor could not complete the update check.",
  download: "OpenDucktor could not download the update.",
  install: "OpenDucktor could not start the update install.",
} satisfies Record<AppUpdateOperation, string>;

export const getAppUpdateStatusDisplay = (state: AppUpdateState): AppUpdateStatusDisplay => {
  if (state.status === "disabled") {
    if (state.disabledCode === "unsupported_web_runner") {
      return {
        badgeVariant: "outline",
        label: "Browser runner",
        description: state.disabledReason,
      };
    }
    if (state.disabledCode === "not_packaged") {
      return {
        badgeVariant: "outline",
        label: "Development build",
        description: "Automatic updates are disabled while running OpenDucktor in development.",
      };
    }
    return {
      badgeVariant: "outline",
      label: "Updates unavailable",
      description: state.disabledReason,
    };
  }
  if (state.status === "checking") {
    return {
      badgeVariant: "secondary",
      label: "Checking for updates",
      description: "Looking for a newer OpenDucktor release.",
    };
  }
  if (state.status === "upToDate") {
    return {
      badgeVariant: "success",
      label: "OpenDucktor is up to date",
      description: "No newer packaged release is available.",
    };
  }
  if (state.status === "available") {
    return {
      badgeVariant: "warning",
      label: "Update available",
    };
  }
  if (state.status === "downloading") {
    return {
      badgeVariant: "secondary",
      label: "Downloading update",
    };
  }
  if (state.status === "downloaded") {
    if (state.installRetryDisabled === true) {
      if (requiresManualAppUpdate(state)) {
        return {
          badgeVariant: "warning",
          label: "Manual update required",
        };
      }
      return {
        badgeVariant: "danger",
        label: "Install needs attention",
        description: "Automatic installation stopped.",
      };
    }
    if (state.installRequested === true) {
      return {
        badgeVariant: "secondary",
        label: "Installing update",
        description: "Installing... Keep the app open.",
      };
    }
    return {
      badgeVariant: "success",
      label: "Ready to install",
    };
  }
  if (state.status === "error") {
    return {
      badgeVariant: "danger",
      label: "Update error",
      description: ERROR_STATUS_DESCRIPTIONS[state.error.operation],
    };
  }
  return {
    badgeVariant: "outline",
    label: "Updates ready",
    description: "OpenDucktor will ask before downloading or installing updates.",
  };
};

export const getAppUpdatePromptKey = (state: AppUpdateState): string => {
  const version = getAppUpdateAvailableVersion(state) ?? state.currentVersion;
  const error = getAppUpdateError(state);
  const checkedAt = getAppUpdateCheckedAt(state);
  const marker = error
    ? `${error.operation}:${error.code}:${checkedAt ?? ""}:${error.message}`
    : (checkedAt ?? getAppUpdateDisabledReason(state) ?? "");
  return `${state.status}:${version}:${marker}`;
};
