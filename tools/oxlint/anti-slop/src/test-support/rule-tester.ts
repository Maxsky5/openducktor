import { beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type ExpectedError =
  | {
      readonly messageId: string;
      /** Without data, each placeholder of the message matches any text. */
      readonly data?: Readonly<Record<string, string>>;
    }
  /** Text of the error that the rule throws. */
  | { readonly thrown: string };

type RuleCase = {
  readonly name?: string;
  readonly code: string;
  readonly filename?: string;
  readonly options?: readonly unknown[];
};

type RuleCases = {
  readonly valid: readonly (RuleCase | string)[];
  readonly invalid: readonly (RuleCase & { readonly errors: number | readonly ExpectedError[] })[];
};

type TestedRule = { readonly meta?: { readonly messages?: Readonly<Record<string, string>> } };

type LintReport = {
  readonly diagnostics: readonly { readonly message: string; readonly filename: string }[];
};

const pluginEntries = {
  "anti-slop": "../index.ts",
  "anti-slop-effect": "../effect/index.ts",
  architecture: "../architecture/index.ts",
  "expo-router": "../expo-router/index.ts",
  "lint-gaps": "../lint-gaps/index.ts",
  unistyles: "../unistyles/index.ts",
} as const;

type RuleId = `${keyof typeof pluginEntries}/${string}`;

const isPluginName = (name: string): name is keyof typeof pluginEntries => name in pluginEntries;

const escapePattern = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");

const messagePattern = (rule: TestedRule, error: ExpectedError): RegExp => {
  if ("thrown" in error) return new RegExp(escapePattern(error.thrown), "u");
  const template = rule.meta?.messages?.[error.messageId];
  if (template === undefined) throw new Error(`The rule has no message '${error.messageId}'.`);
  const source = template
    .split(/\{\{\s*(\w+)\s*\}\}/u)
    .map((part, index) => {
      if (index % 2 === 0) return escapePattern(part);
      const value = error.data?.[part];
      return value === undefined ? "[\\s\\S]+" : escapePattern(value);
    })
    .join("");
  return new RegExp(`^${source}$`, "u");
};

/** Keeps the folders of an absolute path. On POSIX, a Windows path stays one file name. */
const relativeFilename = (filename: string): string =>
  filename.replace(/^[A-Za-z]:/u, "").replace(/^\/+/u, "");

const caseDirectory = (index: number): string => `case-${index}`;

const lintCases = async (
  ruleId: RuleId,
  cases: readonly RuleCase[],
  extension: string,
): Promise<string[][]> => {
  const pluginName = ruleId.slice(0, ruleId.indexOf("/"));
  if (!isPluginName(pluginName)) throw new Error(`No plugin has the name '${pluginName}'.`);
  const root = await mkdtemp(join(tmpdir(), "openducktor-lint-rule-"));
  try {
    const config = {
      categories: { correctness: "off" },
      plugins: [],
      jsPlugins: [
        {
          name: pluginName,
          specifier: fileURLToPath(new URL(pluginEntries[pluginName], import.meta.url)),
        },
      ],
      overrides: cases.map(({ options = [] }, index) => ({
        files: [`${caseDirectory(index)}/**`],
        rules: { [ruleId]: ["error", ...options] },
      })),
    };
    await writeFile(join(root, ".oxlintrc.json"), JSON.stringify(config));
    await Promise.all(
      cases.map(async ({ code, filename }, index) => {
        const file = join(
          root,
          caseDirectory(index),
          relativeFilename(filename ?? `code.${extension}`),
        );
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, code);
      }),
    );
    const lint = Bun.spawn(
      [process.execPath, "lint", "--no-script", "--threads=1", "--format=json", "."],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(lint.stdout).text(),
      new Response(lint.stderr).text(),
      lint.exited,
    ]);
    if (exitCode > 1) throw new Error(`bun lint failed with exit code ${exitCode}.\n${stderr}`);
    const report: LintReport = JSON.parse(stdout);
    const messages = cases.map((): string[] => []);
    for (const { filename, message } of report.diagnostics) {
      const index = Number(/case-(\d+)/u.exec(filename)?.[1]);
      const caseMessages = messages[index];
      if (caseMessages === undefined) throw new Error(`Unexpected report in '${filename}'.`);
      caseMessages.push(message);
    }
    return messages;
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

/** Runs a rule through `bun lint`, the linter that the repository uses, and compares its reports. */
export const testRule = (
  ruleId: RuleId,
  rule: TestedRule,
  { valid, invalid }: RuleCases,
  { extension = "tsx" }: { readonly extension?: "ts" | "tsx" } = {},
): void => {
  describe(ruleId, () => {
    const validCases = valid.map((entry) => (typeof entry === "string" ? { code: entry } : entry));
    let messages: string[][] = [];
    beforeAll(async () => {
      messages = await lintCases(ruleId, [...validCases, ...invalid], extension);
    });

    for (const [index, { name, code }] of validCases.entries()) {
      test(`accepts ${name ?? code}`, () => {
        expect(messages[index]).toEqual([]);
      });
    }
    for (const [index, { name, code, errors }] of invalid.entries()) {
      test(`reports ${name ?? code}`, () => {
        const reported = messages[validCases.length + index];
        if (typeof errors === "number") {
          expect(reported).toHaveLength(errors);
          return;
        }
        expect(reported).toEqual(
          errors.map((error) => expect.stringMatching(messagePattern(rule, error))),
        );
      });
    }
  });
};
