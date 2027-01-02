import {
  type Routine,
  type RoutineCreateInput,
  routineCreateInputSchema,
  type RoutineHistoryInput,
  routineHistoryInputSchema,
  type RoutineRef,
  routineRefSchema,
  type RoutineRun,
  type RoutineSchedulePreview,
  type RoutineSchedulePreviewInput,
  routineSchedulePreviewInputSchema,
  type RoutineSetPausedInput,
  routineSetPausedInputSchema,
  type RoutineUpdateInput,
  routineUpdateInputSchema,
} from "@openducktor/contracts";
import type { HostCommandInvoke, InvokeOptions } from "./invoke-utils";

export class HostRoutineClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  /** Lists the Routines of all open workspaces. */
  async routinesList(options?: InvokeOptions): Promise<Routine[]> {
    return this.invokeFn("routines_list", {}, options);
  }

  /** Lists the newest runs of a Routine, newest first. */
  async routineRunsList(input: RoutineRef, options?: InvokeOptions): Promise<RoutineRun[]> {
    return this.invokeFn("routine_runs_list", routineRefSchema.parse(input), options);
  }

  /** Lists the newest runs of all Routines of one workspace, or of every open one, newest first. */
  async routineHistoryList(
    input: RoutineHistoryInput,
    options?: InvokeOptions,
  ): Promise<RoutineRun[]> {
    return this.invokeFn("routine_history_list", routineHistoryInputSchema.parse(input), options);
  }

  async routineCreate(input: RoutineCreateInput): Promise<Routine> {
    return this.invokeFn("routine_create", routineCreateInputSchema.parse(input));
  }

  async routineUpdate(input: RoutineUpdateInput): Promise<Routine> {
    return this.invokeFn("routine_update", routineUpdateInputSchema.parse(input));
  }

  async routineSetPaused(input: RoutineSetPausedInput): Promise<Routine> {
    return this.invokeFn("routine_set_paused", routineSetPausedInputSchema.parse(input));
  }

  async routineDelete(input: RoutineRef): Promise<void> {
    await this.invokeFn("routine_delete", routineRefSchema.parse(input));
  }

  /** Starts a run at once. It returns before the session of the run exists. */
  async routineRunNow(input: RoutineRef): Promise<RoutineRun> {
    return this.invokeFn("routine_run_now", routineRefSchema.parse(input));
  }

  /** Reads the text and the next due time of a schedule that is not saved. */
  async routineSchedulePreview(
    input: RoutineSchedulePreviewInput,
    options?: InvokeOptions,
  ): Promise<RoutineSchedulePreview> {
    return this.invokeFn(
      "routine_schedule_preview",
      routineSchedulePreviewInputSchema.parse(input),
      options,
    );
  }
}
