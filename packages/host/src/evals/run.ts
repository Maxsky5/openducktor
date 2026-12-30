import { parseArgs } from "node:util";
import { z } from "zod";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { evaluate } from "@openducktor/mcp-server/src/evals/run";
import { scenarios, type Scenario } from "@openducktor/mcp-server/src/evals/scenarios";
import { createEvalSession } from "@openducktor/mcp-server/src/evals/session";
import { evaluateWorkspace } from "./workspace";
import { readEvaluationProfile } from "./profiles";
import { admitConfigDirScope } from "../config/openducktor-config-dir";

const baselineSchema = z.object({
  mode: z.enum(["workspace", "chat-completions"]),
  model: z.string(),
  results: z.array(z.object({ id: z.string(), passed: z.boolean() })),
});

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      "allow-production-config": { type: "boolean" },
      "dry-run": { type: "boolean" },
      runtime: { type: "string" },
      profile: { type: "string" },
      effort: { type: "string" },
      help: { type: "boolean", short: "h" },
      list: { type: "boolean" },
      model: { type: "string" },
      case: { type: "string" },
      samples: { type: "string", default: "1" },
      baseline: { type: "string" },
    },
  });
  if (values.help) {
    console.log(`bun run eval:subagents --list
bun run eval:subagents --runtime <kind> [--profile <id>] --list
bun run eval:subagents (--runtime <kind> | --profile <id>) --model <provider/model>
    [--effort <level>] [--case SUB-01] [--samples 1] [--baseline report.json]

Set OPENDUCKTOR_CONFIG_DIR to the runner directory. Use --allow-production-config for the production root.
Use --dry-run to inspect the Chat Completions input or set ODT_EVAL_URL and pass --model alone for Chat Completions.`);
    return;
  }
  const selected = scenarios.filter((s) => !values.case || s.id === values.case);
  if (!selected.length) throw new Error("Unknown case. Select SUB-01 through SUB-12.");
  const samples = z.coerce.number().int().positive().parse(values.samples);
  const native = values.runtime || values.profile;
  const mode = native ? "workspace" : "chat-completions";
  if (values["dry-run"]) {
    if (native)
      throw new Error("--dry-run only shows Chat Completions input. Omit --runtime and --profile.");
    for (const scenario of selected) {
      const session = await createEvalSession(scenario);
      try {
        console.log(JSON.stringify({ id: scenario.id, ...session.request }));
      } finally {
        await session.close();
      }
    }
    return;
  }
  const cwd = await mkdtemp(join(tmpdir(), "odt-eval-"));
  try {
    let model: string;
    let run: (scenario: Scenario) => ReturnType<typeof evaluate>;
    if (native || values.list || !values.model) {
      if (values["allow-production-config"]) admitConfigDirScope("dev", true);
      const resolved = await Effect.runPromise(readEvaluationProfile(values, cwd));
      if ("list" in resolved) {
        console.log(JSON.stringify(resolved.list, null, 2));
        return;
      }
      const { profile, model: target, effort } = resolved;
      model =
        [profile.id, target.providerId, target.modelId].join("/") + (effort ? "#" + effort : "");
      run = (scenario) => evaluateWorkspace(scenario, cwd, resolved);
    } else {
      const endpoint = process.env.ODT_EVAL_URL;
      if (!endpoint || values.effort)
        throw new Error(
          "Choose --runtime or --profile. Run bun run eval:subagents --help for examples.",
        );
      model = values.model;
      run = (scenario) =>
        evaluate(scenario, { model, endpoint, key: process.env.ODT_EVAL_API_KEY });
    }
    const baseline = values.baseline
      ? baselineSchema.parse(await Bun.file(values.baseline).json())
      : null;
    if (baseline && (baseline.model !== model || baseline.mode !== mode))
      throw new Error("Use the same mode and model as the baseline.");
    const results: Awaited<ReturnType<typeof evaluate>>[] = [];
    for (const scenario of selected) {
      for (let i = 0; i < samples; i++) {
        console.error(model, scenario.id, i + 1, "/", samples);
        const result = await run(scenario);
        console.error(result.passed ? "PASS" : "FAIL " + result.errors.join(" "));
        results.push(result);
      }
    }
    const regressions = selected
      .filter((s) => {
        const before = baseline?.results.filter((r) => r.id === s.id);
        return (
          before?.length &&
          before.every((r) => r.passed) &&
          results.some((r) => r.id === s.id && !r.passed)
        );
      })
      .map((s) => s.id);
    const passed = results.filter((r) => r.passed).length;
    const launches = results.filter((result) => result.firstTry !== null);
    const metrics = {
      firstTryRate: launches.length
        ? launches.filter((result) => result.firstTry).length / launches.length
        : null,
      launches: results.reduce((sum, r) => sum + r.launches, 0),
      missingEfforts: results.reduce((sum, r) => sum + r.missingEfforts, 0),
      invalidCalls: results.reduce((sum, r) => sum + r.invalidCalls, 0),
      extraLookups: results.reduce((sum, r) => sum + r.extraLookups, 0),
      redundantLookups: results.reduce((sum, r) => sum + r.redundantLookups, 0),
      repeatedLookups: results.reduce((sum, r) => sum + r.repeatedLookups, 0),
      invalidLookups: results.reduce((sum, r) => sum + r.invalidLookups, 0),
      polls: results.reduce((sum, r) => sum + r.polls, 0),
      tokens: results.some((r) => r.tokens === null)
        ? null
        : results.reduce((sum, r) => sum + r.tokens!, 0),
    };
    console.log(
      JSON.stringify(
        { mode, model, passed, total: results.length, metrics, regressions, results },
        null,
        2,
      ),
    );
    if (passed < results.length) process.exitCode = 1;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
if (import.meta.main)
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
