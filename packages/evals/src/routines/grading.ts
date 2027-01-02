import { isDeepStrictEqual } from "node:util";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  isOdtRoutineToolName,
  type Routine,
  ROUTINE_DEFAULT_SESSIONS_TO_KEEP,
} from "@openducktor/contracts";
import { type RoutineSeed, routineDueTimes } from "@openducktor/host/evaluation";
import type { McpRequestObserver } from "@openducktor/mcp-server";
import { z } from "zod";
import type { RoutineOutcome, RoutineScenario } from "./scenarios";

const requestSchema = z.object({
  method: z.literal("tools/call"),
  params: z.object({ name: z.string(), arguments: z.json().optional() }),
});
const MODEL_SEARCH = "odt_list_subagent_models";
/** Two schedules with this many equal due times are the same. It covers more than one year. */
const COMPARED_DUE_TIMES = 60;
const COMPARED_FROM = Date.parse("2030-01-01T00:00:00Z");

type Call = { name: string; args: unknown; error: string | null; replyLength: number };

/** Records each tool call of the turn, before the server checks its input. */
export function createCallRecorder() {
  const calls: Call[] = [];
  const observe: McpRequestObserver = (message) => {
    const request = requestSchema.safeParse(message);
    if (!request.success) return;
    const { name, arguments: args } = request.data.params;
    const call: Call = { name, args, error: "Missing tool response.", replyLength: 0 };
    calls.push(call);
    return (response) => {
      const reply = "error" in response ? null : CallToolResultSchema.parse(response.result);
      const content = JSON.stringify(reply?.content ?? response);
      call.replyLength = content.length;
      call.error = reply && !reply.isError ? null : content;
    };
  };
  return { calls, observe };
}

const DEFAULT_SETTINGS = {
  workLocation: "new_worktree",
  sessionsToKeep: ROUTINE_DEFAULT_SESSIONS_TO_KEEP,
};

const sameSchedule = (left: Routine["settings"]["schedule"], right: typeof left) =>
  left.timeZone === right.timeZone &&
  isDeepStrictEqual(
    routineDueTimes(left, COMPARED_FROM, COMPARED_DUE_TIMES),
    routineDueTimes(right, COMPARED_FROM, COMPARED_DUE_TIMES),
  );

type Expected = NonNullable<RoutineScenario["created"]>;
const checkRoutine = (
  { settings, state }: Routine,
  expected: Expected,
  seed: RoutineSeed | undefined,
): string[] => {
  const problem = (isWrong: boolean, text: string) =>
    isWrong ? [`${settings.name}: ${text}`] : [];
  const schedule = expected.schedule ?? seed?.schedule;
  const named = { ...DEFAULT_SETTINGS, ...expected.settings };
  return [
    ...problem(
      schedule !== undefined && !sameSchedule(settings.schedule, schedule),
      `wrong schedule ${JSON.stringify(settings.schedule)}.`,
    ),
    ...(expected.prompt ?? []).flatMap((pattern) =>
      problem(!pattern.test(settings.prompt), `the prompt misses ${pattern}.`),
    ),
    ...(expected.notInPrompt ?? []).flatMap((pattern) =>
      problem(pattern.test(settings.prompt), `the prompt must not have ${pattern}.`),
    ),
    ...problem(
      seed !== undefined && !expected.prompt && settings.prompt !== seed.prompt,
      "the prompt changed.",
    ),
    ...problem(
      !isDeepStrictEqual({ ...settings, ...named }, settings),
      `expected the settings ${JSON.stringify(named)}.`,
    ),
    ...problem(
      expected.effort !== undefined && settings.model.variant !== expected.effort,
      `wrong effort ${settings.model.variant}.`,
    ),
    ...problem(
      state !== (expected.state ?? (seed?.paused ? "paused" : "active")),
      `wrong state ${state}.`,
    ),
  ];
};

/** Grades the saved Routines, and counts what the agent needed for them. */
export function gradeRoutines(
  scenario: RoutineScenario,
  calls: readonly Call[],
  { routines, approvals, answer }: RoutineOutcome,
) {
  const seeds = scenario.seeds ?? [];
  const created = routines.filter(({ settings }) =>
    seeds.every(({ name }) => name !== settings.name),
  );
  // Another tool, such as a search of the tasks, costs a call. It does not make the Routine wrong.
  const isGraded = (name: string) => isOdtRoutineToolName(name) || name === MODEL_SEARCH;
  const errors = calls.flatMap(({ name, error }) =>
    isGraded(name) && error !== null && !(scenario.reply === "reject" && approvals > 0)
      ? [`${name} failed: ${error}`]
      : [],
  );
  const wantsCreate = scenario.created !== undefined;
  if (created.length !== Number(wantsCreate))
    errors.push(`Expected ${Number(wantsCreate)} new Routines, and found ${created.length}.`);
  else if (scenario.created) errors.push(...checkRoutine(created[0]!, scenario.created, undefined));
  for (const seed of seeds) {
    const expected = scenario.expected[seed.name] ?? {};
    const routine = routines.find(({ settings }) => settings.name === seed.name);
    if (expected === "deleted") {
      if (routine) errors.push(`${seed.name} still exists.`);
    } else if (routine) errors.push(...checkRoutine(routine, expected, seed));
    else errors.push(`${seed.name} no longer exists.`);
  }
  const changes =
    Number(wantsCreate || scenario.reply === "reject") + Object.keys(scenario.expected).length;
  if (approvals !== changes)
    errors.push(`Expected ${changes} approval requests, and found ${approvals}.`);
  if (scenario.answer && !scenario.answer.test(answer)) errors.push("The answer is wrong.");
  return {
    id: scenario.id,
    goal: scenario.goal,
    passed: errors.length === 0,
    errors,
    extraCalls: Math.max(0, calls.length - scenario.calls),
    invalidCalls: calls.filter(({ name, error }) => isGraded(name) && error !== null).length,
    replyLength: calls.reduce((sum, call) => sum + call.replyLength, 0),
    approvals,
    answer,
    calls,
  };
}
