import {
  modelMentions,
  modelProfileKey,
  modelTargetSchema,
  ODT_SUBAGENT_TOOL_SCHEMAS,
  ODT_SUBAGENT_TOOL_RESPONSE_SCHEMAS,
  SendSessionMessageInputSchema,
  parseJsonWith,
} from "@openducktor/contracts";
import { z } from "zod";
import { childLink, type Scenario } from "./scenarios";

const argsSchema = z.record(z.string(), z.json());
const suppliedEffort = z.object({ model: z.object({ effort: z.json() }) });
const lookup = "odt_list_subagent_models";
const launch = "odt_start_subagent";
const follow = "odt_send_session_message";

type Attempt = {
  name: string;
  args: z.infer<typeof argsSchema> | string;
  lookup?: "redundant" | "repeated" | "invalid";
  error?: string;
  step: number | null;
};

function launchTiming(expected: number, launches: Attempt[]) {
  if (expected < 2) return "not-applicable";
  if (launches.length !== expected || launches.some((c) => c.step === null)) return "unmeasured";
  return new Set(launches.map((c) => c.step)).size === 1 ? "same-turn" : "separate-turns";
}

type ToolReply = { isError?: boolean | undefined; structuredContent?: unknown; content?: unknown };

export function createScenarioRecorder(scenario: Scenario) {
  const calls: Attempt[] = [];
  const completeMention = modelMentions(scenario.prompt).some(
    ({ target }) => target.efforts !== undefined,
  );
  let resolvedLookup: Attempt | undefined;
  const pending = new Set(scenario.targets.map(modelProfileKey));

  function accept(attempt: Attempt, reply: ToolReply) {
    const { name, args } = attempt;
    if (name === lookup) {
      const search = ODT_SUBAGENT_TOOL_SCHEMAS[lookup].parse(args);
      const page = ODT_SUBAGENT_TOOL_RESPONSE_SCHEMAS[lookup].parse(reply.structuredContent);
      delete attempt.lookup;
      if (completeMention && !scenario.lookupModelId) attempt.lookup = "redundant";
      else if (resolvedLookup) attempt.lookup = "repeated";
      else if (scenario.lookupModelId) {
        const found = new Set(page.models.map(modelProfileKey));
        const coversMissing =
          !search.providerId &&
          !search.runtimeKind &&
          !search.runtimeProfileId &&
          !search.cursor &&
          !page.problem &&
          !page.remaining &&
          !page.nextCursor &&
          (!search.query ||
            scenario.lookupModelId.toLowerCase().includes(search.query.toLowerCase())) &&
          !page.models.some((m) => m.modelId === scenario.lookupModelId);
        const conclusive = scenario.targets.length
          ? scenario.targets.every((m) => found.has(modelProfileKey(m)))
          : coversMissing;
        if (conclusive) resolvedLookup = attempt;
      }
    } else if (name === launch) {
      const { model, mode } = ODT_SUBAGENT_TOOL_SCHEMAS[launch].parse(args);
      const target = modelTargetSchema.strip().safeParse(model);
      if (!target.success || !pending.delete(modelProfileKey(target.data)))
        attempt.error = "Unexpected or duplicate target.";
      if (scenario.effort && scenario.effort !== model.effort) attempt.error = "Wrong effort.";
      if (scenario.mode && scenario.mode !== (mode ?? "async"))
        attempt.error = "Wrong launch mode.";
    } else if (name === follow) {
      if (SendSessionMessageInputSchema.parse(args).session !== childLink)
        attempt.error = "Wrong session.";
    } else attempt.error = "Unexpected tool.";
  }

  return {
    record(name: string, raw: string, step: number | null) {
      const args = parseJsonWith(argsSchema, raw);
      const attempt: Attempt = {
        name,
        args: args ?? raw,
        step,
        error: args ? "Missing tool response." : "Invalid JSON arguments.",
      };
      if (name === lookup) attempt.lookup = "invalid";
      const prematureLaunch =
        name === launch &&
        scenario.lookupModelId &&
        (!resolvedLookup || (step !== null && resolvedLookup.step === step));
      calls.push(attempt);
      return {
        args,
        finish(reply: ToolReply) {
          if (reply.isError) {
            attempt.error = JSON.stringify(
              reply.structuredContent ?? reply.content ?? "MCP call failed.",
            );
            return;
          }
          delete attempt.error;
          accept(attempt, reply);
          if (prematureLaunch) attempt.error = "Launch before a conclusive search.";
        },
      };
    },
    /** Chat Completions has no native subagents, so its count is null. */
    grade(answer: string, nativeSubagents: number | null = null) {
      const expected = [
        ...(scenario.lookupModelId ? [lookup] : []),
        ...scenario.targets.map(() => launch),
        ...(scenario.followUp ? [follow] : []),
      ];
      const errors = calls.flatMap((c) => (c.error ? [c.error] : []));
      if (scenario.lookupModelId && !resolvedLookup)
        errors.push("Search did not cover the requested model.");
      if (pending.size) errors.push("Missing target.");
      if (nativeSubagents !== null && nativeSubagents > 0 !== !!scenario.native)
        errors.push(
          scenario.native ? "Expected a native subagent." : "Unexpected native subagent.",
        );
      const launches = calls.filter((c) => c.name === launch);
      const firstAction = calls.findIndex((c) => c.name === launch || c.name === follow);
      const parallelism = launchTiming(scenario.targets.length, launches);
      if (parallelism === "separate-turns") errors.push("Expected parallel launches.");
      if (expected.length !== calls.length || expected.some((name, i) => name !== calls[i]?.name))
        errors.push(
          expected.length
            ? "Expected calls in order: " + expected.join(", ")
            : "Expected no tool calls.",
        );
      if (
        scenario.unavailable &&
        !/unavailable|(?:not|isn['’]t) (?:available|supported|found|enabled|an? (?:supported |available )?(?:effort|option)\b)|cannot|can['’]t|couldn['’]t|does(?:n['’]t| not) (?:support|offer)|no (?:such|match(?:ing)?)\b/i.test(
          answer,
        )
      )
        errors.push("Missing unavailability report.");
      if (scenario.id === "SUB-12" && !answer.trim()) errors.push("Missing answer.");
      return {
        id: scenario.id,
        parallelism,
        answer,
        calls,
        errors,
        passed: errors.length === 0,
        firstTry: scenario.targets.length
          ? launches.length === scenario.targets.length &&
            launches.every((c) => !c.error) &&
            !pending.size
          : null,
        extraLookups: Math.max(
          0,
          calls.filter((c) => c.name === lookup).length - Number(!!scenario.lookupModelId),
        ),
        redundantLookups: calls.filter((c) => c.lookup === "redundant").length,
        repeatedLookups: calls.filter((c) => c.lookup === "repeated").length,
        invalidLookups: calls.filter((c) => c.lookup === "invalid").length,
        launches: launches.length,
        nativeSubagents,
        missingEfforts: launches.filter(({ args }) => !suppliedEffort.safeParse(args).success)
          .length,
        polls:
          firstAction < 0
            ? 0
            : calls
                .slice(firstAction + 1)
                .filter(
                  (c) =>
                    c.name === "odt_get_subagent" ||
                    c.name === "odt_wait_session_reply" ||
                    c.name === "odt_read_session",
                ).length,
        invalidCalls: calls.filter((c) => c.error).length,
      };
    },
  };
}
