import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type EvaluationRuntime, resolveEvaluationRuntime } from "@openducktor/host/evaluation";
import { z } from "zod";
import { findRegressions, finish, readBaseline, runCli, runSamples } from "../samples";
import { createCallRecorder, gradeRoutines } from "./grading";
import { type RoutineScenario, scenarios } from "./scenarios";

const MODE = "routines";

async function evaluate(scenario: RoutineScenario, runtime: EvaluationRuntime) {
  const { calls, observe } = createCallRecorder();
  const { prompt } = scenario;
  const outcome = await runtime.runRoutines({
    prompt: prompt instanceof Function ? prompt(runtime.modelId) : prompt,
    seeds: scenario.seeds ?? [],
    reply: scenario.reply ?? "approve_once",
    observe,
  });
  return gradeRoutines(scenario, calls, outcome);
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      "allow-production-config": { type: "boolean" },
      runtime: { type: "string" },
      profile: { type: "string" },
      effort: { type: "string" },
      help: { type: "boolean", short: "h" },
      list: { type: "boolean" },
      model: { type: "string" },
      case: { type: "string", multiple: true },
      samples: { type: "string", default: "1" },
      baseline: { type: "string" },
    },
  });
  if (values.help) {
    console.log(`bun run eval:routines --list
bun run eval:routines --runtime <kind> [--profile <id>] --list
bun run eval:routines (--runtime <kind> | --profile <id>) --model <provider/model>
    [--effort <level>] [--case ROU-01]... [--samples 1] [--baseline report.json]

Set OPENDUCKTOR_CONFIG_DIR to the runner directory. Use --allow-production-config for the production root.`);
    return;
  }
  const samples = z.coerce.number().int().positive().parse(values.samples);
  const selected = scenarios.filter(({ id }) => !values.case || values.case.includes(id));
  if (selected.length === 0) throw new Error("Unknown case. Select ROU-01 through ROU-17.");
  // The host compares canonical repository paths. The macOS temporary folder is behind a symlink.
  const cwd = await mkdtemp(join(await realpath(tmpdir()), "odt-eval-"));
  try {
    const runtime = await resolveEvaluationRuntime(values, cwd);
    if ("list" in runtime) {
      console.log(JSON.stringify(runtime.list, null, 2));
      return;
    }
    const { model } = runtime;
    const baseline = await readBaseline(values.baseline, MODE, model);
    const results = await runSamples(selected, samples, model, (scenario) =>
      evaluate(scenario, runtime),
    );
    const sum = (key: "extraCalls" | "invalidCalls" | "replyLength") =>
      results.reduce((total, result) => total + result[key], 0);
    finish({
      mode: MODE,
      model,
      passed: results.filter(({ passed }) => passed).length,
      total: results.length,
      metrics: {
        extraCalls: sum("extraCalls"),
        invalidCalls: sum("invalidCalls"),
        replyLength: sum("replyLength"),
      },
      regressions: findRegressions(selected, results, baseline),
      results,
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
await runCli(main);
