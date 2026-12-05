import { Effect } from "effect";
import { z } from "zod";
import {
  type HostError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { AgentAssetRecord } from "../../ports/runtime-agent-asset-port";
import { editAssetFile, readAssetText, realAssetPath } from "./asset-files";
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
type SkillConfigEntry = z.infer<typeof skillConfigEntrySchema>;

type CodexSkillToggle = {
  readonly path: string | null;
  readonly realPath: string | null;
  readonly name: string | null;
  readonly enabled: boolean;
};

export type CodexAssetSettings = {
  readonly userConfigPath: string;
  readonly skillConfig: ReadonlyArray<CodexSkillToggle>;
  readonly untrustedReason: string | null;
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

export const readCodexAssetSettings = (input: {
  userConfigPath: string;
  repoRoot: string | null;
  codexHome: string;
}): Effect.Effect<CodexAssetSettings, HostError> =>
  Effect.gen(function* () {
    const file = yield* readAssetText(input.userConfigPath);
    const { parsed } = yield* parseConfig(input.userConfigPath, file?.text ?? "", userConfigSchema);
    const skillConfig = yield* Effect.forEach(
      parsed.skills?.config ?? [],
      (entry) =>
        Effect.gen(function* () {
          return {
            path: entry.path ?? null,
            realPath: entry.path ? yield* realAssetPath(entry.path) : null,
            name: entry.name ?? null,
            enabled: entry.enabled !== false,
          };
        }),
      { concurrency: "unbounded" },
    );
    const repoRealPath = input.repoRoot ? yield* realAssetPath(input.repoRoot) : null;
    return {
      userConfigPath: input.userConfigPath,
      skillConfig,
      untrustedReason: repoRealPath
        ? trustReason(parsed.projects, repoRealPath, input.codexHome)
        : null,
    };
  });

export const codexSkillEnabled = (
  settings: CodexAssetSettings,
  path: string | null,
  name: string,
): boolean => {
  let enabled = true;
  for (const entry of settings.skillConfig) {
    const matches =
      entry.path !== null
        ? path !== null && (entry.path === path || entry.realPath === path)
        : entry.name === name;
    if (matches) enabled = entry.enabled;
  }
  return enabled;
};

const writeToml = (path: string, root: string | null, render: (text: string) => string) =>
  editAssetFile(path, root, (text) =>
    Effect.try({
      try: () => render(text),
      catch: (cause) => toHostOperationError(cause, "codexAgentAssets.writeConfig", { path }),
    }),
  );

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
    const matches = (entry: SkillConfigEntry) =>
      entry.path !== undefined
        ? entry.path === path || entry.path === realPath
        : entry.name === record.name;
    yield* writeToml(userConfigPath, null, (text) => {
      const { document, parsed } = parseConfigText(userConfigPath, text, userConfigSchema);
      const raw = readJsonPath(document, ["skills", "config"]);
      const entries = Array.isArray(raw) ? raw : [];
      const kept = entries.filter((_entry, index) => {
        const entry = parsed.skills?.config?.[index];
        return !entry || !matches(entry);
      });
      const config = enabled ? kept : [...kept, { path: realPath, enabled: false }];
      const current = document.skills;
      const skills: JsonObject = isJsonObject(current) ? { ...current } : {};
      if (config.length === 0) delete skills.config;
      else skills.config = config;
      if (Object.keys(skills).length === 0) delete document.skills;
      else document.skills = skills;
      return patchTomlDocument(text, document);
    });
  });
