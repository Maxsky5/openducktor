import { parseArgs } from "node:util";
import { z } from "zod";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluate } from "./adapters/chat-completions";
import { scenarios } from "./subagents/scenarios";
import { createEvalSession } from "./adapters/session";
import { evaluateWorkspace } from "./adapters/workspace";
import { resolveEvaluationRuntime } from "@openducktor/host/evaluation";
import { type Evaluate, type Sample, report, baselineSchema } from "./report";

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
  const samples = z.coerce.number().int().positive().parse(values.samples);
  const native = values.runtime || values.profile;
  const matching = scenarios.filter((s) => !values.case || s.id === values.case);
  if (!matching.length) throw new Error("Unknown case. Select SUB-01 through SUB-13.");
  const selected = matching.filter((s) => native || !s.native);
  if (!selected.length && !values.list)
    throw new Error(values.case + " needs a runner profile. Pass --runtime or --profile.");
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
  // The host compares canonical repository paths. The macOS temporary folder is behind a symlink.
  const cwd = await mkdtemp(join(await realpath(tmpdir()), "odt-eval-"));
  try {
    let model: string;
    let run: Evaluate;
    if (native || values.list || !values.model) {
      const resolved = await resolveEvaluationRuntime(values, cwd);
      if ("list" in resolved) {
        console.log(JSON.stringify(resolved.list, null, 2));
        return;
      }
      model = resolved.model;
      run = (scenario) => evaluateWorkspace(scenario, resolved);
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
    const results: Sample[] = [];
    for (const scenario of selected) {
      for (let i = 0; i < samples; i++) {
        console.error(model, scenario.id, i + 1, "/", samples);
        const result = await run(scenario);
        console.error(result.passed ? "PASS" : "FAIL " + result.errors.join(" "));
        results.push(result);
      }
    }
    const summary = report(mode, model, selected, results, baseline);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.passed < results.length) process.exitCode = 1;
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
