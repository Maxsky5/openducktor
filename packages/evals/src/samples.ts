import { z } from "zod";

/** The results of an earlier run, to find the cases that passed then and fail now. */
const baselineSchema = z.object({
  mode: z.string(),
  model: z.string(),
  results: z.array(z.object({ id: z.string(), passed: z.boolean() })),
});
export type Baseline = z.infer<typeof baselineSchema>;

type Graded = { id: string; passed: boolean; errors: readonly string[] };

export async function readBaseline(path: string | undefined, mode: string, model: string) {
  if (!path) return null;
  const baseline = baselineSchema.parse(await Bun.file(path).json());
  if (baseline.model !== model || baseline.mode !== mode)
    throw new Error("Use the same mode and model as the baseline.");
  return baseline;
}

/** Runs each scenario `samples` times, one after the other, with the progress on standard error. */
export async function runSamples<Scenario extends { id: string }, Result extends Graded>(
  scenarios: readonly Scenario[],
  samples: number,
  model: string,
  run: (scenario: Scenario) => Promise<Result>,
): Promise<Result[]> {
  const results: Result[] = [];
  for (const scenario of scenarios)
    for (let i = 0; i < samples; i++) {
      console.error(model, scenario.id, i + 1, "/", samples);
      const result = await run(scenario);
      console.error(result.passed ? "PASS" : "FAIL " + result.errors.join(" "));
      results.push(result);
    }
  return results;
}

/** The scenarios that passed each sample of the baseline and now fail at least one. */
export const findRegressions = (
  scenarios: readonly { id: string }[],
  results: readonly Graded[],
  baseline: Baseline | null,
): string[] =>
  scenarios
    .filter(({ id }) => {
      const before = baseline?.results.filter((result) => result.id === id);
      return (
        before?.length &&
        before.every(({ passed }) => passed) &&
        results.some((result) => result.id === id && !result.passed)
      );
    })
    .map(({ id }) => id);

/** Prints the report of a run, and sets the exit code of a failed sample. */
export function finish<Summary extends { passed: number; total: number }>(summary: Summary) {
  console.log(JSON.stringify(summary, null, 2));
  if (summary.passed < summary.total) process.exitCode = 1;
}

export async function runCli(main: () => Promise<void>) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
