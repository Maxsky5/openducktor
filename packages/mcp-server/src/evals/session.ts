import { AsyncLocalStorage } from "node:async_hooks";
import { CallToolResultSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { RuntimeKind } from "@openducktor/contracts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  MODEL_DELEGATION_GUIDANCE,
  modelMentions,
  ODT_SUBAGENT_TOOL_NAMES,
  ODT_SUBAGENT_TOOL_SCHEMAS,
  SendSessionMessageInputSchema,
  SUBAGENT_QUESTION_GUIDANCE,
  SUBAGENT_RUNNING_NEXT,
  SUBAGENT_TIMEOUT_NEXT,
  parseJsonWith,
} from "@openducktor/contracts";
import { z } from "zod";
import { createMcpServer } from "../mcp-server";
import { catalog, childLink, type Scenario } from "./scenarios";

const names = [
  ...ODT_SUBAGENT_TOOL_NAMES,
  "odt_send_session_message",
  "odt_wait_session_reply",
  "odt_read_session",
];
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

export async function createEvalSession(scenario: Scenario, runtime: RuntimeKind = "codex") {
  const active = new AsyncLocalStorage<Attempt>();
  const calls: Attempt[] = [];
  const completeMention = modelMentions(scenario.prompt).some(
    ({ target }) => target.efforts !== undefined,
  );
  let lookupResolved = false;
  const pending = new Set(scenario.targets);
  const ids = new Set<string>();
  const server = await createMcpServer(
    { hostUrl: "http://eval.invalid", workspaceId: "demo", forbidWorkspaceIdInput: true },
    {
      env: {
        ODT_RUNTIME_KIND: runtime,
        ODT_RUNTIME_SESSION_ID: "parent",
        ODT_RUNTIME_CALLER_BINDING_ID: "parent",
        ODT_ALLOWED_TOOLS: names.join(","),
      },
      skipsHostChecks: true,
      fetchImpl: async (url) => {
        const attempt = active.getStore();
        if (!attempt || !url.endsWith("/" + attempt.name))
          throw new Error("Unexpected bridge call.");
        if (attempt.name === lookup) {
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
        if (attempt.name === follow)
          return Response.json({
            sendId: "sent",
            delivery: "started",
            note: SUBAGENT_RUNNING_NEXT,
          });
        if (attempt.name !== launch) throw new Error("Unexpected tool.");
        const { mode, model, clientRequestId } = ODT_SUBAGENT_TOOL_SCHEMAS[launch].parse(
          attempt.args,
        );
        const target = catalog.find(
          (m) =>
            m.modelId === model.modelId &&
            m.providerId === model.providerId &&
            m.runtimeKind === model.runtimeKind &&
            m.runtimeProfileId === model.runtimeProfileId,
        );
        if (!target) throw new Error("Expected the exact model and runtime profile.");
        if (
          model.effort === null ? target.efforts.length > 0 : !target.efforts.includes(model.effort)
        )
          throw new Error("Invalid effort for this model.");
        if (ids.has(clientRequestId)) throw new Error("Duplicate clientRequestId.");
        ids.add(clientRequestId);
        if (!pending.delete(target)) attempt.error = "Unexpected or duplicate target.";
        if (scenario.effort && scenario.effort !== model.effort) attempt.error = "Wrong effort.";
        if (scenario.mode && scenario.mode !== (mode ?? "async"))
          attempt.error = "Wrong launch mode.";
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
      },
    },
  );
  const client = new Client({ name: "subagent-eval", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await server.connect(right);
  await client.connect(left);
  const { tools } = await client.listTools();
  async function invoke(name: string, raw: string, step: number | null): Promise<CallToolResult> {
    const args = parseJsonWith(argsSchema, raw);
    const attempt: Attempt = { name, args: args ?? raw, step };
    calls.push(attempt);
    if (!args) {
      if (name === lookup) attempt.lookup = "invalid";
      attempt.error = "Invalid JSON arguments.";
      return { isError: true, content: [{ type: "text" as const, text: attempt.error }] };
    }
    if (
      name === follow &&
      SendSessionMessageInputSchema.safeParse(args).data?.session !== childLink
    )
      attempt.error = "Wrong session.";
    const reply = await active.run(attempt, () =>
      client.callTool({
        name,
        arguments: args,
        _meta: { threadId: "parent", "ai.opencode/sessionID": "parent" },
      }),
    );
    if (reply.isError) {
      if (name === lookup) attempt.lookup = "invalid";
      attempt.error = JSON.stringify(reply.structuredContent ?? reply.content);
    }
    return CallToolResultSchema.parse(reply);
  }
  const instructions = [MODEL_DELEGATION_GUIDANCE, SUBAGENT_QUESTION_GUIDANCE].join("\n");
  return {
    tools,
    invoke,
    instructions,
    request: {
      messages: [
        {
          role: "system",
          content: instructions,
        },
        { role: "user", content: scenario.prompt },
      ],
      tools: tools.map(({ name, description, inputSchema }) => ({
        type: "function",
        function: { name, description, parameters: inputSchema },
      })),
    },
    async call(name: string, raw: string, step = 0) {
      const reply = await invoke(name, raw, step);
      return JSON.stringify(reply.structuredContent ?? reply.content);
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
    async close() {
      await client.close();
      await server.close();
    },
  };
}
