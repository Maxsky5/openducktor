import type { HostError } from "../../effect/host-errors";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import type { WorkspaceSettingsError } from "../workspaces/workspace-settings-model";

/** A failure of a Routine service, from the store, the settings, or a runner. */
export type RoutineError = HostError | TaskStoreError | WorkspaceSettingsError;
