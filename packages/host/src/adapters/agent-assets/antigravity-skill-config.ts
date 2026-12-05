import { isAbsolute, join } from "node:path";
import type { AgentAssetLevel } from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import type { AgentAssetRoots } from "../../ports/runtime-agent-asset-port";
import { readAssetText } from "./asset-files";
import { parseOrFix } from "./asset-store-support";
import { parseJsonDocument } from "./native-documents";

export type AntigravitySkillEntry = {
  readonly path: string;
  readonly level: AgentAssetLevel;
  readonly workspace: boolean;
  readonly includeOnly: ReadonlyArray<RegExp> | null;
  readonly exclude: ReadonlyArray<RegExp>;
};

const skillConfigSchema = z.object({
  entries: z
    .array(
      z.object({
        path: z.string(),
        include_only: z.array(z.string()).optional(),
        exclude: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});

const pattern = (source: string) => new RegExp(`^(?:${source})$`);

const readConfig = (file: string, workspace: boolean, roots: AgentAssetRoots) =>
  Effect.gen(function* () {
    const read = yield* readAssetText(file);
    if (!read) return [];
    return yield* parseOrFix("skills", file, () => {
      const parsed = skillConfigSchema.safeParse(parseJsonDocument(read.text, file));
      if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
      return (parsed.data.entries ?? []).flatMap((entry): AntigravitySkillEntry[] => {
        const home = entry.path === "~" || entry.path.startsWith("~/");
        const relative = !home && !isAbsolute(entry.path);
        if (relative && !roots.repoRoot) return [];
        const path = home
          ? join(roots.homeDir, entry.path.slice(1))
          : relative && roots.repoRoot
            ? join(roots.repoRoot, entry.path)
            : entry.path;
        return [
          {
            path,
            level: relative ? "repository" : "user",
            workspace,
            includeOnly: entry.include_only?.map(pattern) ?? null,
            exclude: (entry.exclude ?? []).map(pattern),
          },
        ];
      });
    });
  });

export const readAntigravitySkillEntries = (roots: AgentAssetRoots, configDir: string) =>
  Effect.gen(function* () {
    const [workspace, user] = yield* Effect.all(
      [
        roots.repoRoot
          ? readConfig(join(roots.repoRoot, ".agents", "skills.json"), true, roots)
          : Effect.succeed([]),
        readConfig(join(configDir, "skills.json"), false, roots),
      ],
      { concurrency: "unbounded" },
    );
    return [...workspace, ...user];
  });

export const entryReadsSkill = (entry: AntigravitySkillEntry, name: string) =>
  (entry.includeOnly === null || entry.includeOnly.some((item) => item.test(name))) &&
  !entry.exclude.some((item) => item.test(name));
