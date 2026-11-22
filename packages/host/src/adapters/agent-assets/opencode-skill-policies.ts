import type { AgentAssetLevel } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import { editAssetFile } from "./asset-files";
import { appendJsonArrayItem, editJsonDocument } from "./jsonc-edits";
import {
  type Context,
  decidingRule,
  type JsonValue,
  matchesResource,
  type OpenCodeAssetSettings,
  parseConfig,
  type PolicyFile,
  policyListsSchema,
  type PolicyRule,
  policyRuleSchema,
  SKILL_POLICY,
  type ToggleTarget,
} from "./opencode-asset-settings";
import type { RuntimeAssetState } from "./runtime-agent-asset-adapter";

const isOwnRule = (rule: PolicyRule, skillId: string) =>
  rule.action === "skill.use" && rule.resource === skillId;

const isOwnSkillRule = (value: JsonValue, skillId: string) => {
  const rule = policyRuleSchema.safeParse(value);
  return rule.success && isOwnRule(rule.data, skillId);
};

const decidingSkillRule = (policies: ReadonlyArray<PolicyFile>, skillId: string) =>
  decidingRule(policies, SKILL_POLICY, skillId);

const enableRules = (
  settings: OpenCodeAssetSettings,
  target: ToggleTarget,
  skillId: string,
): PolicyRule[] | null => {
  const at = settings.policies.findLastIndex((policy) => policy.realPath === target.realPath);
  const after = settings.policies.map((policy, index) =>
    index === at && !policy.resolved
      ? { ...policy, rules: policy.rules.filter((rule) => !isOwnRule(rule, skillId)) }
      : policy,
  );
  const still = decidingSkillRule(after, skillId);
  if (still?.rule.effect !== "deny") return [];
  return at >= after.indexOf(still.file)
    ? [{ action: "skill.use", resource: skillId, effect: "allow" }]
    : null;
};

export const skillDenied = (context: Context, skillId: string) =>
  decidingSkillRule(context.settings.policies, skillId)?.rule.effect === "deny";

export const skillState = (
  context: Context,
  skillId: string,
  level: AgentAssetLevel,
): RuntimeAssetState => {
  const { settings } = context;
  const target = settings.toggleTargets[level];
  const decision = decidingSkillRule(settings.policies, skillId);
  const enabled = decision?.rule.effect !== "deny";
  const stateReason = enabled
    ? null
    : `A skill.use policy in ${decision?.file.file ?? "a managed OpenCode config"} denies this skill.`;
  const withoutToggle = (toggleReason: string): RuntimeAssetState => ({
    enabled,
    stateReason,
    toggle: false,
    toggleReason,
  });
  if (!target) return withoutToggle("Open a workspace to change this setting.");
  if (target.readOnlyReason) return withoutToggle(target.readOnlyReason);
  if (/[*?]/u.test(skillId)) {
    return withoutToggle(
      `The ID ${skillId} holds * or ?, which a skill.use policy reads as a wildcard. Change the policy by hand.`,
    );
  }
  const others = (settings.skills ?? [])
    .map((skill) => skill.id)
    .filter((other) => other !== skillId && matchesResource(skillId, other));
  if (others.length > 0) {
    return withoutToggle(
      `A skill.use rule for ${skillId} would also match ${[...new Set(others)].join(", ")}. Change the policy by hand.`,
    );
  }
  if (!enabled && enableRules(settings, target, skillId) === null) {
    return withoutToggle(
      `A skill.use policy in ${decision?.file.file ?? "a managed OpenCode config"} decides this state. Change it there.`,
    );
  }
  return { enabled, stateReason, toggle: true, toggleReason: null };
};

export const setSkillEnabled = (
  context: Context,
  skillId: string,
  level: AgentAssetLevel,
  enabled: boolean,
) =>
  Effect.gen(function* () {
    const target = context.settings.toggleTargets[level];
    if (!target) {
      return yield* new HostValidationError({
        field: "level",
        message: "Open a workspace to change a repository skill of OpenCode.",
      });
    }
    const root = level === "repository" ? context.roots.repoRoot : null;
    yield* editAssetFile(target.file, root, (current) =>
      parseConfig(target.file, current).pipe(
        Effect.map((document) => {
          const { policies } = policyListsSchema.parse(document);
          let text = current;
          const own = policies.flatMap((rule, index) =>
            isOwnSkillRule(rule, skillId) ? [index] : [],
          );
          for (const index of own.reverse()) {
            text = editJsonDocument(text, ["policies", index], undefined);
          }
          const added: ReadonlyArray<PolicyRule> = enabled
            ? (enableRules(context.settings, target, skillId) ?? [])
            : [{ action: "skill.use", resource: skillId, effect: "deny" }];
          for (const rule of added) text = appendJsonArrayItem(text, ["policies"], rule);
          return text;
        }),
      ),
    );
  });
