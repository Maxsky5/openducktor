import {
  type AgentSessionLiveRef,
  type AgentTranscriptModelSelection,
  ODT_ROUTINE_TOOL_RESPONSE_SCHEMAS,
  ODT_ROUTINE_TOOL_SCHEMAS,
  ROUTINE_DEFAULT_SESSIONS_TO_KEEP,
  resolveRuntimeProfileId,
  type Routine,
  type RoutineApprovalReview,
  type RoutineChanges,
  routineChangesSchema,
  routineSchema,
  type RoutineSchedule,
  type RoutineSettings,
  routineSettingsSchema,
  type RoutineToolChanges,
  type ListedRoutine,
  ROUTINE_TOOL_PROMPT_PREVIEW,
  type RoutineToolSettings,
} from "@openducktor/contracts";
import type {
  OdtRequestCaller,
  RoutineToolCommitInput,
  RoutineToolPrepareInput,
} from "@openducktor/contracts/runner-link";
import { subagentModelSelection } from "@openducktor/core";
import { Effect } from "effect";
import { type JSONType, z } from "zod";
import { HostValidationError } from "../../effect/host-errors";
import { checkoutCandidates, type RunnerRegistryPort } from "../../ports/runner-registry-port";
import type { SavedOwnerResolver } from "../agent-sessions/saved-owner-resolver";
import { parseResponse, parseToolInput } from "../mcp/odt-mcp-bridge-model";
import { isDirectCaller, resolveRequestCaller } from "../mcp/odt-mcp-bridge-tool-context";
import type { SubagentCaller } from "../mcp/odt-mcp-bridge-subagent-tools";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";
import { applyChanges, effectiveChanges } from "../../domain/routines/routine-settings";
import {
  localIso,
  readScheduleText,
  writeScheduleText,
} from "../../domain/routines/routine-schedule";
import type { RoutineError } from "./routine-error";
import {
  createRoutineTexts,
  type RoutineTextDependencies,
  toolModelOf,
} from "./routine-tool-texts";
import type { RoutineService } from "./routine-service";

export type RoutineToolsDependencies = RoutineTextDependencies & {
  routines: Pick<
    RoutineService,
    | "list"
    | "find"
    | "create"
    | "update"
    | "setPaused"
    | "delete"
    | "validateNew"
    | "validateUpdate"
    | "validateResume"
  >;
  registry: Pick<RunnerRegistryPort, "list" | "listBindings">;
  settings: Pick<WorkspaceSettingsService, "listCustomAgentRoles" | "getEffectiveRepoConfig">;
  /** Reads the live calling session and its model. */
  identifyCaller: (caller: SubagentCaller) => Effect.Effect<
    {
      parent: {
        target: Pick<AgentSessionLiveRef, "runnerId" | "runtimeKind"> & {
          runtimeProfileId: string;
        };
      };
      current: AgentTranscriptModelSelection | null;
    },
    RoutineError
  >;
};

/**
 * The exact change that the user approves. The runner returns it, and the server checks it again.
 * `reviewed` has the settings that the review showed, so an edit in the meantime needs a new review.
 */
const proposalSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("create"),
    routineId: z.uuid(),
    settings: routineSettingsSchema,
  }),
  z.strictObject({
    kind: z.literal("update"),
    routineId: z.string().min(1),
    changes: routineChangesSchema,
    reviewed: routineSchema.shape.settings,
  }),
  z.strictObject({ kind: z.literal("pause"), routineId: z.string().min(1) }),
  z.strictObject({
    kind: z.literal("resume"),
    routineId: z.string().min(1),
    reviewed: routineSchema.shape.settings,
  }),
  z.strictObject({ kind: z.literal("delete"), routineId: z.string().min(1), name: z.string() }),
]);
type Proposal = z.infer<typeof proposalSchema>;
type Prepared = { proposal: Proposal; review: RoutineApprovalReview };

const invalid = (field: string, message: string) => new HostValidationError({ field, message });

/** Finds an entry by its ID or its exact name. A failure names the available values. */
const findNamed = <Entry extends { id: string; name: string }>(
  entries: readonly Entry[],
  value: string,
  field: "runner" | "role",
): Effect.Effect<Entry, HostValidationError> => {
  const byId = entries.find(({ id }) => id === value);
  if (byId) return Effect.succeed(byId);
  const [entry, other] = entries.filter(({ name }) => name === value);
  if (entry && !other) return Effect.succeed(entry);
  const values = entries.map(({ id, name }) => `${name} (${id})`).join(", ");
  return Effect.fail(
    invalid(
      field,
      entry
        ? `More than one ${field} has the name “${value}”. Give its ID: ${values}.`
        : `There is no ${field} “${value}”. ${values ? `Use one of: ${values}.` : `This workspace has no ${field}.`}`,
    ),
  );
};

const readSchedule = (
  text: string,
  defaultTimeZone: string,
): Effect.Effect<RoutineSchedule, HostValidationError> =>
  Effect.fromResult(readScheduleText(text, defaultTimeZone)).pipe(
    Effect.mapError(() =>
      invalid(
        "schedule",
        `“${text}” is no schedule. Give a cron expression with 5 fields, such as 0 8 * * 1-5, or a time without an offset for one run, such as 2030-01-31T22:00. A time zone can follow it, such as 0 8 * * 1-5 Europe/Paris.`,
      ),
    ),
  );

const previewOf = (prompt: string) =>
  prompt.length > ROUTINE_TOOL_PROMPT_PREVIEW
    ? `${prompt.slice(0, ROUTINE_TOOL_PROMPT_PREVIEW)}…`
    : prompt;

/**
 * The Routine tools of agents. `prepare` checks a change and adds the defaults of the calling
 * session, without a save. The runner then asks the user, and `commit` saves the approved change.
 */
export const createRoutineTools = (deps: RoutineToolsDependencies) => {
  const { routines } = deps;
  const texts = createRoutineTexts(deps);

  /** Only a main session can change Routines. A subagent returns its findings to its parent. */
  const requireMainSession = (
    savedOwners: SavedOwnerResolver,
    workspaceId: string | null,
    caller: OdtRequestCaller,
  ) =>
    Effect.gen(function* () {
      if (!workspaceId || !caller)
        return yield* invalid("caller", "Call this tool from an active OpenDucktor session.");
      const owner = yield* resolveRequestCaller(savedOwners, workspaceId, caller);
      if (owner.delegated || !isDirectCaller(caller, owner))
        return yield* invalid(
          "caller",
          "A subagent cannot change Routines. Return the request to the main session.",
        );
      return { workspaceId, owner };
    });

  /** The settings that an agent names. Each field that it leaves out stays undefined. */
  const readChanges = (
    workspaceId: string,
    input: RoutineToolChanges,
    parent: { runtimeKind: RoutineSettings["model"]["runtimeKind"]; runtimeProfileId: string },
    defaultTimeZone: string,
  ) =>
    Effect.gen(function* () {
      const changes: RoutineChanges = {};
      if (input.name !== undefined) changes.name = input.name;
      if (input.prompt !== undefined) changes.prompt = input.prompt;
      if (input.schedule !== undefined)
        changes.schedule = yield* readSchedule(input.schedule, defaultTimeZone);
      if (input.model !== undefined) changes.model = subagentModelSelection(parent, input.model);
      if (input.runner) {
        const available = (yield* checkoutCandidates(deps.registry, workspaceId)).map(
          ({ runnerId, displayName }) => ({ id: runnerId, name: displayName }),
        );
        changes.runnerId = (yield* findNamed(available, input.runner, "runner")).id;
      }
      if (input.role || input.role === null)
        changes.customAgentRoleId =
          input.role === null
            ? null
            : (yield* findNamed(yield* deps.settings.listCustomAgentRoles(), input.role, "role"))
                .id;
      if (input.currentCheckout !== undefined)
        changes.workLocation = input.currentCheckout ? "current_checkout" : "new_worktree";
      if (input.targetBranch !== undefined) changes.targetBranch = input.targetBranch;
      if (input.sessionsToKeep !== undefined) changes.sessionsToKeep = input.sessionsToKeep;
      return changes;
    });

  /** The settings of a new Routine: the input of the agent, or the defaults of its session. */
  const readNewSettings = (caller: SubagentCaller, input: RoutineToolSettings, timeZone: string) =>
    Effect.gen(function* () {
      const { workspaceId } = caller;
      const { parent, current } = yield* deps.identifyCaller(caller);
      const { target } = parent;
      const { schedule, ...changes } = yield* readChanges(workspaceId, input, target, timeZone);
      if (!schedule) return yield* invalid("schedule", "Give a schedule.");
      const model = changes.model ?? (current && { ...current, runtimeKind: target.runtimeKind });
      if (!model)
        return yield* invalid(
          "model",
          "This session uses the default model of its harness, so the Routine needs a model. Find one with odt_list_subagent_models, and give it in model.",
        );
      const defaults: RoutineSettings = {
        name: input.name,
        prompt: input.prompt,
        schedule,
        model,
        runnerId: target.runnerId,
        workLocation: "new_worktree",
        targetBranch:
          changes.targetBranch ??
          (yield* deps.settings.getEffectiveRepoConfig(workspaceId, "server")).defaultTargetBranch,
        customAgentRoleId: null,
        sessionsToKeep: ROUTINE_DEFAULT_SESSIONS_TO_KEEP,
      };
      return {
        ...applyChanges(defaults, changes),
        model: { ...model, runtimeProfileId: model.runtimeProfileId ?? target.runtimeProfileId },
      } satisfies RoutineSettings;
    });

  const prepareCreate = (caller: SubagentCaller, body: JSONType, timeZone: string) =>
    Effect.gen(function* () {
      const { workspaceId } = caller;
      const { workspaceId: _, ...input } = yield* parseToolInput(
        "odt_create_routine",
        ODT_ROUTINE_TOOL_SCHEMAS.odt_create_routine,
        body,
      );
      const settings = yield* readNewSettings(caller, input, timeZone);
      const { dueTimes, nextRunAt } = yield* routines.validateNew({ workspaceId, settings });
      return {
        proposal: { kind: "create", routineId: crypto.randomUUID(), settings },
        review: {
          action: "create",
          name: settings.name,
          details: yield* texts.details(settings, dueTimes.text, nextRunAt),
        },
      } satisfies Prepared;
    });

  const prepareUpdate = (caller: SubagentCaller, body: JSONType) =>
    Effect.gen(function* () {
      const { workspaceId } = caller;
      const {
        workspaceId: _,
        routineId,
        state,
        ...input
      } = yield* parseToolInput(
        "odt_update_routine",
        ODT_ROUTINE_TOOL_SCHEMAS.odt_update_routine,
        body,
      );
      const ref = { workspaceId, routineId };
      const routine = yield* routines.find(ref);
      const { name } = routine.settings;
      if (state !== undefined) {
        const paused = state === "paused";
        if (routine.state === state)
          return yield* invalid("state", `The Routine “${name}” is already ${state}.`);
        if (paused && routine.state === "completed")
          return yield* invalid("state", `The Routine “${name}” is complete and has no next run.`);
        if (paused)
          return {
            proposal: { kind: "pause", routineId },
            review: { action: "pause", name },
          } satisfies Prepared;
        const nextRunAt = yield* routines.validateResume(ref);
        return {
          proposal: { kind: "resume", routineId, reviewed: routine.settings },
          review: {
            action: "resume",
            name,
            details: yield* texts.details(routine.settings, routine.scheduleText, nextRunAt),
          },
        } satisfies Prepared;
      }
      const { model, schedule } = routine.settings;
      const named = yield* readChanges(
        workspaceId,
        input,
        {
          runtimeKind: model.runtimeKind,
          runtimeProfileId: model.runtimeProfileId ?? model.runtimeKind,
        },
        schedule.timeZone,
      );
      // The tools cannot name an OpenCode agent, so an edit in the same harness profile keeps it.
      if (
        named.model &&
        model.profileId !== undefined &&
        named.model.runtimeKind === model.runtimeKind &&
        named.model.runtimeProfileId ===
          resolveRuntimeProfileId(model.runtimeKind, model.runtimeProfileId)
      )
        named.model = { ...named.model, profileId: model.profileId };
      // The review shows only the settings that change, so the approval covers only these.
      const changes = effectiveChanges(routine.settings, named);
      const settings = yield* routines.validateUpdate(ref, changes);
      const differences = yield* texts.differences(routine.settings, settings);
      if (differences.length === 0)
        return yield* invalid("changes", `The Routine “${name}” already has these settings.`);
      return {
        proposal: { kind: "update", routineId, changes, reviewed: routine.settings },
        review: { action: "update", name, changes: differences },
      } satisfies Prepared;
    });

  const prepareDelete = (caller: SubagentCaller, body: JSONType) =>
    Effect.gen(function* () {
      const { routineId } = yield* parseToolInput(
        "odt_delete_routine",
        ODT_ROUTINE_TOOL_SCHEMAS.odt_delete_routine,
        body,
      );
      const { name } = (yield* routines.find({ workspaceId: caller.workspaceId, routineId }))
        .settings;
      return {
        proposal: { kind: "delete", routineId, name },
        review: { action: "delete", name },
      } satisfies Prepared;
    });

  const listed = (
    { id, settings, state, nextRunAt, lastRun }: Routine,
    sources: Effect.Success<typeof texts.readSources>,
    prompt: string,
  ): Effect.Effect<ListedRoutine, RoutineError> =>
    Effect.gen(function* () {
      const names = yield* texts.names(settings, sources);
      const { timeZone } = settings.schedule;
      const local = (instant: string) => localIso(Date.parse(instant), timeZone);
      return {
        routineId: id,
        name: settings.name,
        state,
        prompt,
        schedule: writeScheduleText(settings.schedule),
        nextRunAt: nextRunAt && local(nextRunAt),
        model: toolModelOf(settings.model),
        runner: names.runner,
        currentCheckout: settings.workLocation === "current_checkout",
        targetBranch: settings.targetBranch,
        role: names.role,
        sessionsToKeep: settings.sessionsToKeep,
        lastRun: lastRun && {
          result: lastRun.result,
          at: local(lastRun.at),
          ...(lastRun.reason && { reason: lastRun.reason.message }),
        },
      };
    });

  const save = (workspaceId: string, proposal: Exclude<Proposal, { kind: "delete" }>) =>
    Effect.gen(function* () {
      const ref = { workspaceId, routineId: proposal.routineId };
      switch (proposal.kind) {
        case "create":
          return yield* routines.create(
            { workspaceId, settings: proposal.settings },
            ref.routineId,
          );
        case "update":
          return yield* routines.update({ ...ref, changes: proposal.changes }, proposal.reviewed);
        case "pause":
          return yield* routines.setPaused({ ...ref, paused: true });
        case "resume":
          return yield* routines.setPaused({ ...ref, paused: false }, proposal.reviewed);
      }
    });

  return {
    /** Lists the Routines of the workspace of the calling session. */
    list: (savedOwners: SavedOwnerResolver, body: JSONType, caller: OdtRequestCaller) =>
      Effect.gen(function* () {
        const name = "odt_list_routines";
        const { workspaceId, routineId } = yield* parseToolInput(
          name,
          ODT_ROUTINE_TOOL_SCHEMAS[name],
          body,
        );
        if (!workspaceId || !caller)
          return yield* invalid("caller", "Call this tool from an active OpenDucktor session.");
        yield* resolveRequestCaller(savedOwners, workspaceId, caller);
        const saved = routineId
          ? [yield* routines.find({ workspaceId, routineId })]
          : (yield* routines.list()).filter((routine) => routine.workspaceId === workspaceId);
        const sources = yield* texts.readSources;
        return yield* parseResponse(name, ODT_ROUTINE_TOOL_RESPONSE_SCHEMAS[name], {
          routines: yield* Effect.forEach(saved, (routine) => {
            const { prompt } = routine.settings;
            return listed(routine, sources, routineId ? prompt : previewOf(prompt));
          }),
        });
      }),
    /** Checks one change, and describes it for the user. It saves nothing. */
    prepare: (
      savedOwners: SavedOwnerResolver,
      { toolName, workspaceId, body, caller, timeZone }: RoutineToolPrepareInput,
    ): Effect.Effect<Prepared, RoutineError> =>
      Effect.gen(function* () {
        const session = yield* requireMainSession(savedOwners, workspaceId, caller);
        switch (toolName) {
          case "odt_create_routine":
            return yield* prepareCreate(session, body, timeZone);
          case "odt_update_routine":
            return yield* prepareUpdate(session, body);
          case "odt_delete_routine":
            return yield* prepareDelete(session, body);
        }
      }),
    /** Saves a change that the user approved. The checks run again on the current data. */
    commit: (
      savedOwners: SavedOwnerResolver,
      { workspaceId, caller, proposal: raw }: RoutineToolCommitInput,
    ) =>
      Effect.gen(function* () {
        yield* requireMainSession(savedOwners, workspaceId, caller);
        const parsed = proposalSchema.safeParse(raw);
        if (!parsed.success)
          return yield* invalid(
            "proposal",
            "The approved change is invalid. Update the server and the runner to the same OpenDucktor version.",
          );
        const proposal = parsed.data;
        if (proposal.kind === "delete") {
          const name = "odt_delete_routine";
          const { routineId } = proposal;
          yield* routines.delete({ workspaceId, routineId });
          return yield* parseResponse(name, ODT_ROUTINE_TOOL_RESPONSE_SCHEMAS[name], {
            routineId,
            name: proposal.name,
          });
        }
        const name = "odt_update_routine";
        const routine = yield* save(workspaceId, proposal);
        return yield* parseResponse(name, ODT_ROUTINE_TOOL_RESPONSE_SCHEMAS[name], {
          routine: {
            ...(yield* listed(
              routine,
              yield* texts.readSources,
              previewOf(routine.settings.prompt),
            )),
            workspaceId,
            timeZone: routine.settings.schedule.timeZone,
            scheduleText: routine.scheduleText,
          },
        });
      }),
  };
};
export type RoutineTools = ReturnType<typeof createRoutineTools>;
