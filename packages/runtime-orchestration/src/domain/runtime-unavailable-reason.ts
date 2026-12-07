import type { HostRuntimeFailure, HostRuntimeLifecycleState } from "@openducktor/contracts";

export type RuntimeUnavailableReason = {
  readonly message: string;
  readonly nextAction: string;
};

/** Explains why a runtime profile cannot accept work, and what the user does next. */
export const describeUnavailableRuntime = (
  label: string,
  state: HostRuntimeLifecycleState,
  failure: HostRuntimeFailure | null,
  shuttingDown: boolean,
): RuntimeUnavailableReason => {
  // Shutdown stops every runtime. Its state then no longer explains why it rejects work.
  if (shuttingDown) {
    return {
      message: `OpenDucktor is shutting down. The ${label} runtime does not accept work.`,
      nextAction: "Start OpenDucktor again.",
    };
  }
  switch (state) {
    case "disabled":
      return {
        message: `The ${label} runtime is disabled.`,
        nextAction: "Turn it on in Settings > Agent runtimes.",
      };
    case "error":
      return {
        message: failure?.message ?? `The ${label} runtime failed.`,
        nextAction: failure?.nextAction ?? "Restart the runtime from Diagnostics.",
      };
    case "ready":
      return {
        message: `The ${label} runtime is applying a lifecycle action.`,
        nextAction: "Wait for the action to finish.",
      };
    case "stopping":
      return {
        message: `The ${label} runtime is stopping.`,
        nextAction: "Wait for it to finish stopping.",
      };
    default:
      return {
        message: `The ${label} runtime is ${state}.`,
        nextAction: "Wait for the runtime to become ready.",
      };
  }
};
