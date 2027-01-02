import {
  routineCreateInputSchema,
  routineHistoryInputSchema,
  routineRefSchema,
  routineSchedulePreviewInputSchema,
  routineSetPausedInputSchema,
  routineUpdateInputSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { HostValidationError } from "../../effect/host-errors";
import type { RoutineError } from "../../application/routines/routine-error";
import type { RoutineService } from "../../application/routines/routine-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { decodeCommandInput } from "./command-inputs";

/** Gives the client the setting that a command refused, so its form shows the message there. */
const withRefusedField = <A>(command: Effect.Effect<A, RoutineError>) =>
  command.pipe(
    Effect.catchTag("HostValidationError", ({ message, field, cause }) =>
      Effect.fail(
        new HostValidationError(
          field === undefined
            ? { message, cause }
            : { message, field, cause, details: { reason: "routine_setting_refused", field } },
        ),
      ),
    ),
  );

const noInputSchema = z.strictObject({}).optional();

/** Clients read the Routines again after `openducktor://routines-changed`. */
export const createRoutineCommandHandlers = (
  routines: Pick<
    RoutineService,
    | "list"
    | "listRuns"
    | "listHistory"
    | "create"
    | "update"
    | "setPaused"
    | "delete"
    | "runNow"
    | "previewSchedule"
  >,
) =>
  ({
    routines_list: (args) =>
      decodeCommandInput(noInputSchema, args, "routines_list").pipe(
        Effect.andThen(() => routines.list()),
      ),
    routine_runs_list: (args) =>
      decodeCommandInput(routineRefSchema, args, "routine_runs_list").pipe(
        Effect.flatMap(routines.listRuns),
      ),
    routine_history_list: (args) =>
      decodeCommandInput(routineHistoryInputSchema, args, "routine_history_list").pipe(
        Effect.flatMap(routines.listHistory),
      ),
    routine_create: (args) =>
      decodeCommandInput(routineCreateInputSchema, args, "routine_create").pipe(
        Effect.flatMap((input) => withRefusedField(routines.create(input))),
      ),
    routine_update: (args) =>
      decodeCommandInput(routineUpdateInputSchema, args, "routine_update").pipe(
        Effect.flatMap((input) => withRefusedField(routines.update(input))),
      ),
    routine_set_paused: (args) =>
      decodeCommandInput(routineSetPausedInputSchema, args, "routine_set_paused").pipe(
        Effect.flatMap((input) => withRefusedField(routines.setPaused(input))),
      ),
    routine_delete: (args) =>
      decodeCommandInput(routineRefSchema, args, "routine_delete").pipe(
        Effect.flatMap(routines.delete),
      ),
    routine_run_now: (args) =>
      decodeCommandInput(routineRefSchema, args, "routine_run_now").pipe(
        Effect.flatMap(routines.runNow),
      ),
    routine_schedule_preview: (args) =>
      decodeCommandInput(routineSchedulePreviewInputSchema, args, "routine_schedule_preview").pipe(
        Effect.flatMap(routines.previewSchedule),
      ),
  }) satisfies HostCommandHandlerDefinitions;
