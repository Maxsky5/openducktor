import { describe, expect, test } from "bun:test";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";

const repositoryRoot = path.resolve(import.meta.dir, "..");
const MARKETING_MANIFEST = "apps/marketing-website/package.json";
const MARKETING_PRETTIER_CONFIG = "apps/marketing-website/.prettierrc.json";

const manifestSchema = z.object({
  packageManager: z.string().optional(),
  scripts: z.record(z.string(), z.string()).default({}),
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
  optionalDependencies: z.record(z.string(), z.string()).default({}),
});
const stepSchema = z.object({
  uses: z.string().optional(),
  run: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
});
const stepsSchema = z.object({ steps: z.array(stepSchema).default([]) });
const workflowSchema = z.object({ jobs: z.record(z.string(), stepsSchema) });
const actionSchema = z.object({ runs: stepsSchema });

type Step = z.infer<typeof stepSchema>;
type Command = { readonly source: string; readonly command: string };

const readText = (file: string): Promise<string> =>
  Bun.file(path.join(repositoryRoot, file)).text();

const trackedFiles = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: repositoryRoot })
  .stdout.toString()
  .split("\0")
  .filter((file) => file !== "");

const manifests = await Promise.all(
  trackedFiles
    .filter((file) => path.posix.basename(file) === "package.json")
    .map(async (file) => ({
      file,
      manifest: manifestSchema.parse(await Bun.file(path.join(repositoryRoot, file)).json()),
    })),
);

const jobs: { readonly source: string; readonly steps: readonly Step[] }[] = (
  await Promise.all(
    trackedFiles
      .filter((file) => /^\.github\/(?:workflows|actions)\/.*\.ya?ml$/u.test(file))
      .map(async (file) => {
        const content: unknown = parse(await readText(file), { merge: true });
        if (file.startsWith(".github/actions/")) {
          return [{ source: file, steps: actionSchema.parse(content).runs.steps }];
        }
        return Object.entries(workflowSchema.parse(content).jobs).map(([job, { steps }]) => ({
          source: `${file} (${job})`,
          steps,
        }));
      }),
  )
).flat();

const commandLines = (source: string, script: string): Command[] =>
  script
    .replaceAll(/\\\r?\n/gu, " ")
    .split(/\r?\n|&&|\|\||;/u)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((command) => ({ source, command }));

const commands: readonly Command[] = [
  ...manifests.flatMap(({ file, manifest }) =>
    Object.entries(manifest.scripts).flatMap(([name, script]) =>
      commandLines(`${file} (${name})`, script),
    ),
  ),
  ...jobs.flatMap(({ source, steps }) =>
    steps.flatMap(({ run }) => (run === undefined ? [] : commandLines(source, run))),
  ),
  ...(
    await Promise.all(
      trackedFiles
        .filter((file) => file.startsWith(".husky/"))
        .map(async (file) => commandLines(file, await readText(file))),
    )
  ).flat(),
];

/** Returns the rules that a command breaks. */
const commandProblems = ({ source, command }: Command): string[] => {
  const problems: string[] = [];
  const report = (message: string): void => {
    problems.push(`${source}: ${message}: ${command}`);
  };
  const isAstroFormat = source.startsWith(`${MARKETING_MANIFEST} (format`);
  if (/(?:^|[\s/])(?:oxlint|oxfmt|eslint|biome|dprint|stylelint)(?=\s|$|@)/u.test(command)) {
    report("use bun lint or bun fmt");
  }
  if (/(?:^|[\s/])prettier(?=\s|$|@)/u.test(command) && !isAstroFormat) {
    report("Prettier formats only the Astro files of the marketing website");
  }
  const tool = /\bbun (lint|fmt)(?=\s|$)/u.exec(command)?.[1];
  if (tool !== undefined && !/\s--no-script(?=\s|$)/u.test(command)) report("add --no-script");
  if (tool === "lint" && !/\s--threads=[1-9]\d*(?=\s|$)/u.test(command)) report("add --threads=4");
  if (
    /\bbun check(?=\s|$)/u.test(command) &&
    !/\s--incremental --threads=2(?=\s|$)/u.test(command)
  ) {
    report("add --incremental --threads=2");
  }
  return problems;
};

const isRetiredPackage = (name: string): boolean =>
  /^(?:oxlint|oxfmt|oxlint-tsgolint|eslint|stylelint|dprint|@biomejs\/.+|lint-staged)$/u.test(name);

const isRetiredConfig = (file: string): boolean =>
  /^(?:\.eslintrc.*|\.eslintignore|eslint\.config\..+|biome\.jsonc?|dprint\.jsonc?|\.prettierrc.*|prettier\.config\..+|\.prettierignore|oxlint\.config\..+|oxfmt\.config\..+|\.stylelintrc.*)$/u.test(
    path.posix.basename(file),
  );

describe("Bun version", () => {
  test("packageManager pins an exact version that has bun fmt and bun lint", () => {
    const pin = manifests.find(({ file }) => file === "package.json")?.manifest.packageManager;
    expect(pin).toMatch(/^bun@\d+\.\d+\.\d+$/u);
    expect(Bun.semver.satisfies((pin ?? "").replace("bun@", ""), ">=1.5.0")).toBe(true);
  });

  test("no other file pins a Bun version", () => {
    const pins = trackedFiles.filter((file) =>
      /^(?:\.bun-version|\.tool-versions|\.?mise\.toml)$/u.test(path.posix.basename(file)),
    );
    expect(pins).toEqual([]);
  });

  test("each setup-bun step has a commit pin and reads packageManager from the checkout", () => {
    const problems = jobs.flatMap(({ source, steps }) =>
      steps.flatMap((step, index) => {
        if (!step.uses?.startsWith("oven-sh/setup-bun@")) return [];
        const found: string[] = [];
        if (!/@[0-9a-f]{40}$/u.test(step.uses)) found.push(`${source}: pin setup-bun to a commit`);
        // Without these inputs, the action installs the version of packageManager.
        if (
          step.with?.["bun-version"] !== undefined ||
          step.with?.["bun-version-file"] !== undefined
        ) {
          found.push(`${source}: remove the Bun version input`);
        }
        const isCheckedOut =
          source.startsWith(".github/actions/") ||
          steps.slice(0, index).some(({ uses }) => uses?.startsWith("actions/checkout@"));
        // Without package.json, the action installs the latest version.
        if (!isCheckedOut) found.push(`${source}: check out the repository before setup-bun`);
        return found;
      }),
    );
    expect(problems).toEqual([]);
    expect(jobs.some(({ steps }) => steps.some(({ uses }) => uses?.includes("setup-bun")))).toBe(
      true,
    );
  });
});

describe("formatter and linter", () => {
  test("no manifest installs a retired formatter or linter", () => {
    const problems = manifests.flatMap(({ file, manifest }) =>
      Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.optionalDependencies,
      })
        .filter(
          (name) => isRetiredPackage(name) || (name === "prettier" && file !== MARKETING_MANIFEST),
        )
        .map((name) => `${file}: ${name}`),
    );
    expect(problems).toEqual([]);
  });

  test("the root holds the only lint and format configuration", async () => {
    // bun lint searches the parent directories. A missing root file would select a file outside
    // the repository, and a nested file would replace the root rules for its directory.
    const configs = trackedFiles.filter((file) =>
      /^\.(?:oxlintrc|oxfmtrc)\.jsonc?$/u.test(path.posix.basename(file)),
    );
    expect(configs.toSorted()).toEqual([".oxfmtrc.json", ".oxlintrc.json"]);
    expect(
      trackedFiles.filter((file) => isRetiredConfig(file) && file !== MARKETING_PRETTIER_CONFIG),
    ).toEqual([]);

    const bunConfigs = await Promise.all(
      trackedFiles
        .filter((file) => path.posix.basename(file) === "bunfig.toml")
        .map(async (file) => ({ file, content: await readText(file) })),
    );
    expect(
      bunConfigs
        .filter(({ content }) => /^\s*\[+(?:lint|fmt)\b/mu.test(content))
        .map(({ file }) => file),
    ).toEqual([]);
  });

  test("each command runs bun fmt, bun lint, and bun check with their required flags", () => {
    expect(commands.flatMap(commandProblems)).toEqual([]);
  });

  test("the lint script stops a Bun version that would run it again", () => {
    const root = manifests.find(({ file }) => file === "package.json")?.manifest;
    expect(root?.scripts.prelint).toBe("bun run scripts/require-bun-version.ts");
    // Only the root has the version check, so another lint script could call itself on old versions.
    expect(
      manifests.filter(
        ({ file, manifest }) => file !== "package.json" && "lint" in manifest.scripts,
      ),
    ).toEqual([]);
  });

  test.each([
    "oxlint .",
    "npx eslint .",
    "./node_modules/.bin/oxfmt --check .",
    "bunx biome check",
    "prettier --check src",
    "bun lint --threads=4 .",
    "bun lint --no-script .",
    "bun lint --no-script --threads=0 .",
    "bun fmt --check .",
    "bun check -p tsconfig.json",
    "bun check --incremental -p tsconfig.json",
  ])("rejects %s", (command) => {
    expect(commandProblems({ source: "package.json (check)", command })).not.toEqual([]);
  });
});
