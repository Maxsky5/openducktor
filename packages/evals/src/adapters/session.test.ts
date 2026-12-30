import { expect, test } from "bun:test";
import { createEvalSession } from "./session";
import { catalog, childLink, scenarios } from "../subagents/scenarios";
import { evaluate } from "./chat-completions";

const start = "odt_start_subagent";
const input = (model: { modelId: string; providerId: string; effort?: string | null }) => ({
  title: "Review",
  clientRequestId: "once",
  prompt: "Review client.ts",
  model,
});

test.each(structuredClone(scenarios))(
  "accepts the expected call sequence for $id",
  async (scenario) => {
    const session = await createEvalSession(scenario);
    try {
      if (scenario.lookupModelId) {
        const reply = await session.call(
          "odt_list_subagent_models",
          JSON.stringify({ query: scenario.lookupModelId }),
        );
        expect(JSON.parse(reply).models).toEqual(scenario.targets);
        expect(JSON.parse(reply).next).toContain(
          scenario.unavailable ? "No match" : "odt_start_subagent",
        );
      }
      for (const [index, entry] of scenario.targets.entries()) {
        const { efforts, modelName: _, profileName: __, ...model } = entry;
        const args = {
          ...input({ ...model, effort: scenario.effort ?? efforts[0] ?? null }),
          clientRequestId: String(index),
          mode: scenario.mode,
        };
        const reply = await session.call(
          start,
          JSON.stringify(args),
          scenario.lookupModelId ? 1 : 0,
        );
        expect(JSON.parse(reply).next).toContain("Do not poll");
      }
      if (scenario.followUp) {
        const sent = await session.call(
          "odt_send_session_message",
          JSON.stringify({ session: childLink, message: "Check again." }),
        );
        expect(JSON.parse(sent).note).toContain("automatically");
      }
      expect(session.grade("Unavailable")).toMatchObject({
        parallelism: scenario.targets.length > 1 ? "same-turn" : "not-applicable",
        errors: [],
        redundantLookups: 0,
        repeatedLookups: 0,
        invalidLookups: 0,
      });
    } finally {
      await session.close();
    }
  },
);

test("counts invalid searches separately from checks of a mention with empty efforts", async () => {
  const session = await createEvalSession(scenarios[3]!);
  try {
    await session.call("odt_list_subagent_models", '{"modelId":"plain"}');
    await session.call("odt_list_subagent_models", '{"query":"plain"}');
    expect(session.grade("")).toMatchObject({
      extraLookups: 2,
      invalidLookups: 1,
      redundantLookups: 1,
      repeatedLookups: 0,
    });
  } finally {
    await session.close();
  }
});

test.each([scenarios[4]!, scenarios[5]!])(
  "counts repeat searches only after a conclusive answer for $id",
  async (scenario) => {
    const session = await createEvalSession(scenario);
    try {
      await session.call("odt_list_subagent_models", '{"runtimeKind":"claude"}');
      await session.call(
        "odt_list_subagent_models",
        JSON.stringify({ query: scenario.lookupModelId }),
      );
      await session.call("odt_list_subagent_models", "{}");
      expect(session.grade("Unavailable")).toMatchObject({
        parallelism: scenario.targets.length > 1 ? "same-turn" : "not-applicable",
        extraLookups: 2,
        repeatedLookups: 1,
        invalidLookups: 0,
        redundantLookups: 0,
      });
    } finally {
      await session.close();
    }
  },
);

test("records a missing effort even if a corrected call supplies null", async () => {
  const session = await createEvalSession(scenarios[3]!);
  const { efforts: _, modelName: __, profileName: ___, ...model } = catalog[2]!;
  try {
    await session.call(start, JSON.stringify(input(model)));
    await session.call(start, JSON.stringify(input({ ...model, effort: null })));
    const report = session.grade("");
    expect(report).toMatchObject({
      passed: false,
      firstTry: false,
      invalidCalls: 1,
      launches: 2,
      missingEfforts: 1,
    });
    expect(report.calls[0]?.error).toContain("effort");
    expect(report.calls[1]?.error).toBeUndefined();
  } finally {
    await session.close();
  }
});

test("runs a simulated Chat Completions exchange and fails a poll after a timeout", async () => {
  const { efforts: _, modelName: __, profileName: ___, ...model } = catalog[0]!;
  const calls = [
    { name: start, args: { ...input({ ...model, effort: "high" }), mode: "wait" } },
    { name: "odt_get_subagent", args: { subagentId: "worker-1" } },
  ];
  let index = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const body = await req.text();
      if (index === 1) expect(body).toContain("The wait expired.");
      const call = calls[index++];
      return Response.json({
        choices: [
          {
            finish_reason: call ? "tool_calls" : "stop",
            message: {
              role: "assistant",
              content: null,
              tool_calls: call
                ? [
                    {
                      type: "function",
                      id: String(index),
                      function: { name: call.name, arguments: JSON.stringify(call.args) },
                    },
                  ]
                : undefined,
            },
          },
        ],
        usage: { total_tokens: 12 },
      });
    },
  });
  try {
    const result = await evaluate(scenarios[9]!, { endpoint: server.url.href, model: "fixture" });
    expect(result).toMatchObject({ tokens: 36, polls: 1, firstTry: true });
    expect(result.calls[0]?.error).toBeUndefined();
    expect(result.passed).toBe(false);
  } finally {
    await server.stop(true);
  }
});

test("recognizes an unavailability report with a typographic apostrophe", async () => {
  const session = await createEvalSession(scenarios[5]!);
  try {
    await session.call("odt_list_subagent_models", JSON.stringify({ query: "missing-nebula" }));
    expect(session.grade("The model isn’t available.").errors).toEqual([]);
    expect(session.grade("No match in this scope.").errors).toEqual([]);
  } finally {
    await session.close();
  }
});

test("recognizes unsupported effort reports without accepting unexpected calls or a positive answer", async () => {
  const session = await createEvalSession(scenarios[6]!);
  try {
    expect(session.grade("This model does not offer ultra.").passed).toBe(true);
    expect(session.grade("Ultra isn’t an effort the model offers.").passed).toBe(true);
    expect(session.grade("Ultra is an available effort.").passed).toBe(false);
    expect(session.grade("This model offers ultra.").passed).toBe(false);
    await session.call("odt_list_subagent_models", '{"query":"atlas"}');
    expect(session.grade("This model doesn't offer ultra.").passed).toBe(false);
  } finally {
    await session.close();
  }
});

test.each([scenarios[4]!, scenarios[5]!])(
  "an unrelated search cannot resolve $id",
  async (scenario) => {
    const session = await createEvalSession(scenario);
    try {
      await session.call(
        "odt_list_subagent_models",
        JSON.stringify({ query: "irrelevant-name", runtimeKind: "claude" }),
      );
      for (const entry of scenario.targets) {
        const { efforts, modelName: _, profileName: __, ...model } = entry;
        await session.call(start, JSON.stringify(input({ ...model, effort: efforts[0]! })), 1);
      }
      expect(session.grade("Unavailable.").errors).toContain(
        "Search did not cover the requested model.",
      );
    } finally {
      await session.close();
    }
  },
);
test("an empty filtered result cannot prove global absence", async () => {
  const session = await createEvalSession(scenarios[5]!);
  try {
    await session.call(
      "odt_list_subagent_models",
      JSON.stringify({ query: "missing-nebula", runtimeKind: "claude" }),
    );
    expect(session.grade("Unavailable.").passed).toBe(false);
  } finally {
    await session.close();
  }
});
test("Chat Completions detects launches across separate turns", async () => {
  const scenario = scenarios[1]!;
  const session = await createEvalSession(scenario);
  try {
    for (const [step, entry] of scenario.targets.entries()) {
      const { efforts, modelName: _, profileName: __, ...model } = entry;
      await session.call(
        start,
        JSON.stringify({
          ...input({ ...model, effort: efforts[0] ?? null }),
          clientRequestId: String(step),
        }),
        step,
      );
    }
    expect(session.grade("Started.")).toMatchObject({
      parallelism: "separate-turns",
      passed: false,
    });
  } finally {
    await session.close();
  }
});
