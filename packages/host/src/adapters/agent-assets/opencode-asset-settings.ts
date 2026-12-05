import { join } from "node:path";
import type {
  OpenCodeAssetAgent,
  OpenCodeAssetSkill,
  OpenCodeConfigSource,
} from "@openducktor/adapters-opencode-sdk";
import type { AgentAssetLevel } from "@openducktor/contracts";
import { pathStartsWith } from "@openducktor/path-support";
import { Effect } from "effect";
import { z } from "zod";
import type { HostError } from "../../effect/host-errors";
import { readAssetTextOrFailure } from "./asset-files";
import { parseOrFix, SUBSTITUTION } from "./asset-store-support";
import { parseJsonDocument } from "./native-documents";
import type { RuntimeAssetContext } from "./runtime-agent-asset-adapter";

/** A policy statement as OpenCode decodes it. OpenCode drops any other statement. */
export const policyRuleSchema = z.object({
  action: z.enum([
    "provider.use",
    "tool.use",
    "integration.connect",
    "integration.use",
    "mcp.use",
    "skill.use",
    "plugin.use",
    "websearch.use",
  ]),
  resource: z.string(),
  effect: z.enum(["allow", "deny"]),
});
export type PolicyRule = z.infer<typeof policyRuleSchema>;
export type JsonValue = z.infer<ReturnType<typeof z.json>>;

export const policyListsSchema = z.object({
  policies: z.array(z.json()).catch([]),
  experimental: z.object({ policies: z.array(z.json()).catch([]) }).catch({ policies: [] }),
});

export type PolicyFile = {
  readonly file: string | null;
  readonly realPath: string | null;
  readonly experimental: ReadonlyArray<PolicyRule>;
  readonly rules: ReadonlyArray<PolicyRule>;
  readonly resolved: boolean;
};

export type OpenCodeSource = OpenCodeConfigSource & { readonly realPath: string | null };

export type ToggleTarget = {
  readonly file: string;
  readonly realPath: string;
  readonly readOnlyReason: string | null;
};

export type LevelRoots = {
  readonly repoRoot: string | null;
  readonly repoRealPath: string | null;
  readonly configDir: string;
  readonly configDirRealPath: string;
};

export type OpenCodeAssetSettings = {
  readonly policies: ReadonlyArray<PolicyFile>;
  readonly sources: ReadonlyArray<OpenCodeSource>;
  readonly systemDir: string;
  readonly toggleTargets: { readonly user: ToggleTarget; readonly repository: ToggleTarget | null };
  readonly agents: ReadonlyArray<OpenCodeAssetAgent> | null;
  readonly levelRoots: LevelRoots;
  readonly skills: ReadonlyArray<OpenCodeAssetSkill & { readonly realPath: string }> | null;
  readonly skillRealPaths: ReadonlyMap<string, string>;
  /** The config files whose MCP and agent tables OpenDucktor edits. */
  readonly configFiles: ReadonlyArray<string>;
};

export type Context = RuntimeAssetContext<OpenCodeAssetSettings>;

export const SYSTEM_CONFIG_DIR =
  process.platform === "darwin"
    ? "/Library/Application Support/opencode"
    : process.platform === "win32"
      ? join(process.env.PROGRAMDATA ?? "C:\\ProgramData", "opencode")
      : "/etc/opencode";

const MANAGED_PREFERENCES_DIR = "/Library/Managed Preferences";

const isInside = (folder: string, path: string) => pathStartsWith(path, folder);

export const configSourceLevel = (
  source: { path: string | null; realPath: string | null },
  roots: LevelRoots,
): AgentAssetLevel | null => {
  const within = (folder: string | null, path: string | null) =>
    folder !== null && path !== null && isInside(folder, path);
  if (within(roots.repoRoot, source.path)) return "repository";
  if (within(roots.configDir, source.path)) return "user";
  if (within(roots.repoRealPath, source.realPath)) return "repository";
  if (within(roots.configDirRealPath, source.realPath)) return "user";
  return null;
};

export const isManagedSource = (source: { realPath: string | null }, systemDir: string) =>
  source.realPath === null ||
  isInside(systemDir, source.realPath) ||
  isInside(MANAGED_PREFERENCES_DIR, source.realPath);

const toPolicyRules = (values: ReadonlyArray<JsonValue>): PolicyRule[] =>
  values.flatMap((value) => {
    const rule = policyRuleSchema.safeParse(value);
    return rule.success ? [rule.data] : [];
  });

const readFileRules = (file: string) =>
  Effect.gen(function* () {
    const { file: read, failure } = yield* readAssetTextOrFailure(file);
    if (failure) return null;
    if (!read) return { experimental: [], rules: [] };
    const parsed = yield* Effect.result(parseConfig(file, read.text));
    if (parsed._tag === "Failure") return null;
    const lists = policyListsSchema.parse(parsed.success);
    if (SUBSTITUTION.test(JSON.stringify([lists.experimental.policies, lists.policies]))) {
      return null;
    }
    return {
      experimental: toPolicyRules(lists.experimental.policies),
      rules: toPolicyRules(lists.policies),
    };
  });

export const readOpenCodeSettings = (
  input: Pick<OpenCodeAssetSettings, "sources" | "systemDir" | "toggleTargets" | "levelRoots">,
): Effect.Effect<
  Omit<OpenCodeAssetSettings, "agents" | "skills" | "skillRealPaths" | "configFiles">,
  HostError
> =>
  Effect.gen(function* () {
    const documents = [...input.sources].reverse().filter((source) => source.kind === "document");
    const policies = yield* Effect.forEach(
      documents,
      (source) =>
        Effect.gen(function* () {
          const fromFile =
            source.realPath !== null && !isManagedSource(source, input.systemDir)
              ? yield* readFileRules(source.realPath)
              : null;
          const lists = fromFile ?? {
            experimental: [],
            rules: toPolicyRules(source.policies),
          };
          return {
            file: source.path,
            realPath: source.realPath,
            ...lists,
            resolved: fromFile === null,
          } satisfies PolicyFile;
        }),
      { concurrency: "unbounded" },
    );
    return { ...input, policies };
  });

export const parseConfig = (file: string, text: string) =>
  parseOrFix("config", file, () => parseJsonDocument(text, file));

/**
 * Whether a policy resource matches a value as OpenCode 2.2.5 matches it (`util/wildcard.ts`): the
 * whole value, with `\\` read as `/`, where `*` matches zero or more characters and `?` one. A
 * pattern that ends with ` *` also matches the value without that suffix, so `review *` matches
 * `review`.
 */
export const matchesResource = (pattern: string, value: string) => {
  let source = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  if (source.endsWith(" .*")) source = `${source.slice(0, -3)}( .*)?`;
  return new RegExp(`^${source}$`, process.platform === "win32" ? "si" : "s").test(
    value.replaceAll("\\", "/"),
  );
};

export type PolicyTarget = {
  readonly action: "skill.use" | "mcp.use";
  readonly legacyPrefix: string;
};
export const SKILL_POLICY: PolicyTarget = { action: "skill.use", legacyPrefix: "skill:" };
export const MCP_POLICY: PolicyTarget = { action: "mcp.use", legacyPrefix: "mcp:" };

/**
 * Whether a rule decides an asset. OpenCode still reads the legacy form, an `integration.use`
 * rule with a `skill:` or `mcp:` resource, as the matching action.
 */
const isRuleFor = (rule: PolicyRule, target: PolicyTarget, id: string) => {
  if (rule.action === target.action) return matchesResource(rule.resource, id);
  return (
    rule.action === "integration.use" &&
    rule.resource.startsWith(target.legacyPrefix) &&
    matchesResource(rule.resource.slice(target.legacyPrefix.length), id)
  );
};

/** The last matching rule decides, as in OpenCode. */
export const decidingRule = (
  policies: ReadonlyArray<PolicyFile>,
  target: PolicyTarget,
  id: string,
) => {
  let decision: { file: PolicyFile; rule: PolicyRule } | null = null;
  for (const file of policies) {
    for (const rule of [...file.experimental, ...file.rules]) {
      if (isRuleFor(rule, target, id)) decision = { file, rule };
    }
  }
  return decision;
};
