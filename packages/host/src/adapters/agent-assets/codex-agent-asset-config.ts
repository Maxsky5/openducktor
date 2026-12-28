import type { CodexAppServerConfigReadResponse } from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import {
  type HostError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { AgentAssetRecord, AgentAssetStore } from "../../ports/runtime-agent-asset-port";
import { editAssetFile, readAssetText, realAssetPath } from "./asset-files";
import { readSkillRealPaths } from "./asset-stores";
import {
  isJsonObject,
  type JsonObject,
  parseTomlDocument,
  patchTomlDocument,
  readJsonPath,
} from "./native-documents";

const skillConfigEntrySchema = z
  .object({
    path: z.string().optional(),
    name: z.string().optional(),
    enabled: z.boolean().optional(),
  })
  .loose();
const userConfigSchema = z
  .object({
    skills: z
      .object({ config: z.array(skillConfigEntrySchema).optional() })
      .loose()
      .optional(),
    projects: z
      .record(z.string(), z.object({ trust_level: z.string().optional() }).loose())
      .optional(),
  })
  .loose();

type CodexSkillToggle = {
  readonly realPath: string | null;
  readonly name: string | null;
  readonly enabled: boolean;
};

export type CodexManagedMcpLocks = {
  readonly all: boolean;
  readonly servers: ReadonlySet<string>;
};

export type CodexAssetSettings = {
  readonly userConfigPath: string;
  readonly skillConfig: ReadonlyArray<CodexSkillToggle>;
  /** Codex matches a skill to its config entry by the real path of the skill file. */
  readonly skillRealPaths: ReadonlyMap<string, string>;
  readonly untrustedReason: string | null;
  readonly managedMcpLocks: CodexManagedMcpLocks;
};

const CODEX_LAYERS_ABOVE_THREAD_OVERRIDES = new Set([
  "legacyManagedConfigTomlFromFile",
  "legacyManagedConfigTomlFromMdm",
]);

const managedMcpLayerConfigSchema = z.object({
  mcp_servers: z.record(z.string(), z.unknown()).optional(),
});

export const readCodexManagedMcpLocks = (
  layers: NonNullable<CodexAppServerConfigReadResponse["layers"]>,
): CodexManagedMcpLocks => {
  const servers = new Set<string>();
  for (const layer of layers) {
    if (!CODEX_LAYERS_ABOVE_THREAD_OVERRIDES.has(layer.name.type) || layer.disabledReason) continue;
    const parsed = managedMcpLayerConfigSchema.safeParse(layer.config);
    if (!parsed.success) return { all: true, servers };
    if (parsed.data.mcp_servers === undefined) continue;
    for (const name of Object.keys(parsed.data.mcp_servers)) servers.add(name);
  }
  return { all: false, servers };
};

const parseConfigText = <A>(path: string, text: string, schema: z.ZodType<A>) => {
  const document = parseTomlDocument(text, path);
  const parsed = schema.safeParse(document);
  if (!parsed.success) {
    throw new Error(`${path} has an unexpected shape: ${parsed.error.issues[0]?.message}`);
  }
  return { document, parsed: parsed.data };
};

const parseConfig = <A>(path: string, text: string, schema: z.ZodType<A>) =>
  Effect.try({
    try: () => parseConfigText(path, text, schema),
    catch: (cause) => toHostOperationError(cause, "codexAgentAssets.readConfig", { path }),
  });

const trustReason = (
  projects: Record<string, { trust_level?: string | undefined }> | undefined,
  repoRealPath: string,
  codexHome: string,
): string | null => {
  const level = projects?.[repoRealPath]?.trust_level;
  if (level === "trusted") return null;
  if (level === "untrusted") {
    return `${repoRealPath} is marked as untrusted in the Codex configuration. Codex does not load its project config until you update its trust setting.`;
  }
  return `Codex does not load project config until you add ${repoRealPath} as a trusted project in ${codexHome}/config.toml.`;
};

const readSkillToggles = (config: z.infer<typeof userConfigSchema>) =>
  Effect.forEach(
    config.skills?.config ?? [],
    (entry) =>
      Effect.gen(function* () {
        return {
          realPath: entry.path ? yield* realAssetPath(entry.path) : null,
          name: entry.name ?? null,
          enabled: entry.enabled !== false,
        } satisfies CodexSkillToggle;
      }),
    { concurrency: "unbounded" },
  );

const togglesSkill = (entry: CodexSkillToggle, realPath: string | undefined, name: string) =>
  entry.realPath !== null ? entry.realPath === realPath : entry.name === name;

export const readCodexAssetSettings = (input: {
  userConfigPath: string;
  repoRoot: string | null;
  codexHome: string;
  skillStores: ReadonlyArray<AgentAssetStore>;
}): Effect.Effect<CodexAssetSettings, HostError> =>
  Effect.gen(function* () {
    const file = yield* readAssetText(input.userConfigPath);
    const { parsed } = yield* parseConfig(input.userConfigPath, file?.text ?? "", userConfigSchema);
    const skillConfig = yield* readSkillToggles(parsed);
    const repoRealPath = input.repoRoot ? yield* realAssetPath(input.repoRoot) : null;
    return {
      userConfigPath: input.userConfigPath,
      skillConfig,
      skillRealPaths: yield* readSkillRealPaths(input.skillStores),
      untrustedReason: repoRealPath
        ? trustReason(parsed.projects, repoRealPath, input.codexHome)
        : null,
      managedMcpLocks: { all: false, servers: new Set<string>() },
    };
  });

export const codexSkillEnabled = (
  settings: CodexAssetSettings,
  path: string,
  name: string,
): boolean => {
  const realPath = settings.skillRealPaths.get(path);
  let enabled = true;
  for (const entry of settings.skillConfig) {
    if (togglesSkill(entry, realPath, name)) enabled = entry.enabled;
  }
  return enabled;
};

export const setCodexSkillEnabled = (
  userConfigPath: string,
  record: AgentAssetRecord,
  enabled: boolean,
): Effect.Effect<void, HostError> =>
  Effect.gen(function* () {
    const path = record.path;
    if (!path) {
      return yield* new HostValidationError({
        field: "definition",
        message: `Codex reported no file for the skill ${record.name}, so OpenDucktor cannot turn it off.`,
      });
    }
    const realPath = yield* realAssetPath(path);
    yield* editAssetFile(userConfigPath, null, (text) =>
      Effect.gen(function* () {
        const { document, parsed } = yield* parseConfig(userConfigPath, text, userConfigSchema);
        const toggles = yield* readSkillToggles(parsed);
        const raw = readJsonPath(document, ["skills", "config"]);
        const entries = Array.isArray(raw) ? raw : [];
        const kept = entries.filter((_entry, index) => {
          const toggle = toggles[index];
          return !toggle || !togglesSkill(toggle, realPath, record.name);
        });
        const config = enabled ? kept : [...kept, { path: realPath, enabled: false }];
        const current = document.skills;
        const skills: JsonObject = isJsonObject(current) ? { ...current } : {};
        if (config.length === 0) delete skills.config;
        else skills.config = config;
        if (Object.keys(skills).length === 0) delete document.skills;
        else document.skills = skills;
        return yield* Effect.try({
          try: () => patchTomlDocument(text, document),
          catch: (cause) =>
            toHostOperationError(cause, "codexAgentAssets.writeConfig", { path: userConfigPath }),
        });
      }),
    );
  });
