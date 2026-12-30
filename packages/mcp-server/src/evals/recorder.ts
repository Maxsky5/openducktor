import {
  modelMentions,
  ODT_SUBAGENT_TOOL_SCHEMAS,
  SendSessionMessageInputSchema,
  SUBAGENT_RUNNING_NEXT,
  SUBAGENT_TIMEOUT_NEXT,
  parseJsonWith,
} from "@openducktor/contracts";
import { z } from "zod";
import { catalog, childLink, type Scenario } from "./scenarios";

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

export function createScenarioRecorder(scenario: Scenario) {
  const calls: Attempt[] = [];
  const completeMention = modelMentions(scenario.prompt).some(
    ({ target }) => target.efforts !== undefined,
  );
  let lookupResolved = false;
  const pending = new Set(scenario.targets);
  const ids = new Set<string>();

  return {
    record(name: string, raw: string, step: number | null) {
      const args = parseJsonWith(argsSchema, raw);
      const attempt: Attempt = { name, args: args ?? raw, step };
      calls.push(attempt);
      // The SDK can reject the call before it reaches the bridge.
      attempt.error = args
        ? "MCP rejected " + name + " before dispatch."
        : "Invalid JSON arguments.";
      if (name === lookup) attempt.lookup = "invalid";
      return { attempt, args };
    },
    respond(attempt: Attempt, url: string) {
      try {
        return simulate(attempt, url);
      } catch (error) {
        attempt.error = error instanceof Error ? error.message : String(error);
        if (attempt.name === lookup) attempt.lookup = "invalid";
        throw error;
      }
    },

    grade(answer: string) {
      const expected = [
        ...(scenario.lookupModelId ? [lookup] : []),
        ...scenario.targets.map(() => launch),
        ...(scenario.followUp ? [follow] : []),
      ];
      const errors = calls.flatMap((c) => (c.error ? [c.error] : []));
      if (pending.size) errors.push("Missing target.");
      const launches = calls.filter((c) => c.name === launch);
      const firstAction = calls.findIndex((c) => c.name === launch || c.name === follow);
      if (scenario.targets.length > 1 && new Set(launches.map((c) => c.step)).size > 1)
        errors.push("Expected parallel launches.");
      if (expected.length !== calls.length || expected.some((name, i) => name !== calls[i]?.name))
        errors.push("Expected calls in order: " + expected.join(", "));
      if (
        scenario.unavailable &&
        !/unavailable|(?:not|isn['’]t) (?:available|supported|found|enabled)|cannot|can['’]t|couldn['’]t|does(?:n['’]t| not) (?:support|offer)|no (?:such|match(?:ing)?)\b/i.test(
          answer,
        )
      )
        errors.push("Missing unavailability report.");
      if (scenario.id === "SUB-12" && !answer.trim()) errors.push("Missing answer.");
      return {
        id: scenario.id,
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
  function simulate(attempt: Attempt, url: string) {
    if (!url.endsWith("/" + attempt.name)) throw new Error("Unexpected bridge call.");
    delete attempt.error;
    if (attempt.name === lookup) {
      delete attempt.lookup;
      const search = ODT_SUBAGENT_TOOL_SCHEMAS[lookup].parse(attempt.args);
      const models = catalog.filter(
        (m) =>
          (!search.providerId || m.providerId === search.providerId) &&
          (!search.runtimeKind || m.runtimeKind === search.runtimeKind) &&
          (!search.runtimeProfileId || m.runtimeProfileId === search.runtimeProfileId) &&
          (!search.query || m.modelId.includes(search.query.toLowerCase())),
      );
      if (completeMention && !scenario.lookupModelId) attempt.lookup = "redundant";
      else if (lookupResolved) attempt.lookup = "repeated";
      else if (scenario.lookupModelId) {
        // An unfiltered search covers the whole fixture catalog, including absent models.
        lookupResolved =
          scenario.targets.length > 0
            ? scenario.targets.every((target) => models.includes(target))
            : !search.providerId &&
              !search.runtimeKind &&
              !search.runtimeProfileId &&
              (!search.query || scenario.lookupModelId.includes(search.query.toLowerCase()));
      }
      return Response.json({ models, remaining: 0 });
    }
    if (attempt.name === follow) {
      if (SendSessionMessageInputSchema.safeParse(attempt.args).data?.session !== childLink)
        attempt.error = "Wrong session.";
      return Response.json({
        sendId: "sent",
        delivery: "started",
        note: SUBAGENT_RUNNING_NEXT,
      });
    }
    if (attempt.name !== launch) throw new Error("Unexpected tool.");
    const { mode, model, clientRequestId } = ODT_SUBAGENT_TOOL_SCHEMAS[launch].parse(attempt.args);
    const target = catalog.find(
      (m) =>
        m.modelId === model.modelId &&
        m.providerId === model.providerId &&
        m.runtimeKind === model.runtimeKind &&
        m.runtimeProfileId === model.runtimeProfileId,
    );
    if (!target) throw new Error("Expected the exact model and runtime profile.");
    if (model.effort === null ? target.efforts.length > 0 : !target.efforts.includes(model.effort))
      throw new Error("Invalid effort for this model.");
    if (ids.has(clientRequestId)) throw new Error("Duplicate clientRequestId.");
    ids.add(clientRequestId);
    if (!pending.delete(target)) attempt.error = "Unexpected or duplicate target.";
    if (scenario.effort && scenario.effort !== model.effort) attempt.error = "Wrong effort.";
    if (scenario.mode && scenario.mode !== (mode ?? "async")) attempt.error = "Wrong launch mode.";
    const key = { subagentId: "worker-" + ids.size, runId: "run-" + ids.size };
    if (mode === "wait")
      return Response.json({
        returned: "timeout",
        next: SUBAGENT_TIMEOUT_NEXT,
        run: {
          ...key,
          model,
          title: "Review",
          startedAt: "2026-01-01T00:00:00Z",
          status: "active",
          waitingFor: [],
          pendingInput: [],
          questions: [],
        },
      });
    return Response.json({
      ...key,
      returned: "started",
      status: "starting",
      next: SUBAGENT_RUNNING_NEXT,
    });
  }
}
