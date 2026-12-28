import { basename, dirname } from "node:path";
import type { AgentAssetRecord } from "../../ports/runtime-agent-asset-port";
import { configSourceLevel, type Context } from "./opencode-asset-settings";
import { skillDenied } from "./opencode-skill-policies";
import { apiRecord } from "./runtime-agent-asset-adapter";

const nativeId = (path: string) => basename(dirname(path));

export const unusedSkillReason = (context: Context, path: string): string | null => {
  const catalog = context.settings.skills;
  if (catalog === null) return null;
  const id = nativeId(path);
  const used = catalog.find((skill) => skill.id === id);
  if (used) {
    return used.realPath === context.settings.skillRealPaths.get(path)
      ? null
      : `OpenCode uses another copy of this skill: ${used.path}. Turn that copy on or off.`;
  }
  if (skillDenied(context, id)) return null;
  return "OpenCode does not load this file, such as a skill folder inside another skill folder or a file with front matter that OpenCode rejects.";
};

export const skillRank = (
  context: Context,
  record: AgentAssetRecord,
  storeOrder: number | null,
): number | null => {
  if (record.origin === "api") return 0;
  if (record.path === null) return null;
  return unusedSkillReason(context, record.path) === null ? (storeOrder ?? -1) : null;
};

export const catalogSkillRecords = (
  context: Context,
  fileRecords: ReadonlyArray<AgentAssetRecord>,
): AgentAssetRecord[] => {
  const held = new Set(
    fileRecords.flatMap((record) =>
      record.kind === "skill" && record.path
        ? [`${nativeId(record.path)}\u0000${context.settings.skillRealPaths.get(record.path)}`]
        : [],
    ),
  );
  return (context.settings.skills ?? [])
    .filter((skill) => !held.has(`${skill.id}\u0000${skill.realPath}`))
    .map((skill) =>
      apiRecord({
        runtimeKind: "opencode",
        kind: "skill",
        name: skill.name,
        description: skill.description,
        source: "other",
        sourceLabel: skill.path,
        path: skill.path,
        level: configSourceLevel(
          { path: skill.path, realPath: skill.realPath },
          context.settings.levelRoots,
        ),
        enabled: true,
        toggleReason:
          "OpenCode removes a skill that a policy turns off from its catalog, so the page could not turn this skill on again. Change the policy by hand.",
      }),
    );
};
