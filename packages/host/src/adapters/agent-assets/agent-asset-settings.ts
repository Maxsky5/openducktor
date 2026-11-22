import type {
  AgentAssetIssue,
  AgentAssetModelChoice,
  AgentAssetSkillInvocation,
  RuntimeKind,
} from "@openducktor/contracts";
import { z } from "zod";
import { issue } from "./asset-store-support";
import { isJsonObject, type JsonObject, type NativeValue } from "./native-documents";

export type SettingFields = { readonly [key: string]: NativeValue | undefined };

const MODEL_INVOCATION_KEY = "disable-model-invocation";
const CLAUDE_MENU_KEY = "user-invocable";
const ANTIGRAVITY_MENU_KEY = "disable-slash-command";
/** OpenCode reads this metadata entry before `disable-model-invocation`. */
const OPENCODE_AUTOINVOKE_KEY = "opencode/autoinvoke";

export const SKILL_INVOCATION_KEYS = [MODEL_INVOCATION_KEY, CLAUDE_MENU_KEY, ANTIGRAVITY_MENU_KEY];

const TRUE_WORDS = ["true", "yes", "on", "1"];
const FALSE_WORDS = ["false", "no", "off", "0"];

const nativeBoolean = z
  .union([
    z.boolean(),
    z.literal(1).transform(() => true),
    z.literal(0).transform(() => false),
    z
      .string()
      .transform((text) => text.trim().toLowerCase())
      .pipe(z.enum([...TRUE_WORDS, ...FALSE_WORDS]))
      .transform((word) => TRUE_WORDS.includes(word)),
  ])
  .optional()
  .catch(undefined);
const booleanOf = (value: NativeValue | undefined) => nativeBoolean.parse(value);

const openCodeAutoinvoke = (fields: JsonObject) => {
  const metadata = fields.metadata;
  return isJsonObject(metadata) ? booleanOf(metadata[OPENCODE_AUTOINVOKE_KEY]) : undefined;
};

export const readSkillInvocation = (fields: JsonObject): AgentAssetSkillInvocation => {
  if (booleanOf(fields[MODEL_INVOCATION_KEY]) === true || openCodeAutoinvoke(fields) === false) {
    return "user_only";
  }
  if (
    booleanOf(fields[CLAUDE_MENU_KEY]) === false ||
    booleanOf(fields[ANTIGRAVITY_MENU_KEY]) === true
  ) {
    return "agent_only";
  }
  return "agent_and_user";
};

export const skillInvocationFields = (
  invocation: AgentAssetSkillInvocation,
  readers: ReadonlyArray<RuntimeKind>,
) => ({
  [MODEL_INVOCATION_KEY]:
    invocation === "user_only" && readers.some((reader) => reader !== "codex") ? true : undefined,
  [CLAUDE_MENU_KEY]: invocation === "agent_only" && readers.includes("claude") ? false : undefined,
  [ANTIGRAVITY_MENU_KEY]:
    invocation === "agent_only" && readers.includes("antigravity") ? true : undefined,
});

export const skillInvocationIssues = (
  nativeFields: JsonObject,
  readers: ReadonlyArray<RuntimeKind>,
): AgentAssetIssue[] =>
  readers.includes("opencode") && openCodeAutoinvoke(nativeFields) !== undefined
    ? [
        issue(
          "nativeText",
          `Remove ${OPENCODE_AUTOINVOKE_KEY} from metadata. "Who can start it" sets this for OpenCode.`,
        ),
      ]
    : [];

export const CODEX_SKILL_POLICY_FILE = "agents/openai.yaml";
export const CODEX_IMPLICIT_PATH = ["policy", "allow_implicit_invocation"] as const;

export const codexImplicitInvocation = (invocation: AgentAssetSkillInvocation) =>
  invocation === "user_only" ? false : undefined;

const NO_MODEL: AgentAssetModelChoice = { model: null, effort: null };

const nativeText = z.string().trim().min(1).optional().catch(undefined);
const textOf = (value: NativeValue | undefined) => nativeText.parse(value) ?? null;

const nativeEffort = z
  .union([z.string().trim().min(1), z.number().transform(String)])
  .optional()
  .catch(undefined);
const effortOf = (value: NativeValue | undefined) => nativeEffort.parse(value) ?? null;

export type ModelDialect = {
  readonly keys: ReadonlyArray<string>;
  read(fields: JsonObject): AgentAssetModelChoice;
  write(choice: AgentAssetModelChoice): SettingFields;
  validate(choice: AgentAssetModelChoice): AgentAssetIssue[];
};

export const CLAUDE_MODEL: ModelDialect = {
  keys: ["model", "effort"],
  read: (fields) => {
    const model = textOf(fields.model);
    return { model: model === "inherit" ? null : model, effort: effortOf(fields.effort) };
  },
  write: (choice) => ({ model: choice.model ?? undefined, effort: choice.effort ?? undefined }),
  validate: () => [],
};

export const CODEX_MODEL: ModelDialect = {
  keys: ["model", "model_reasoning_effort"],
  read: (fields) => ({
    model: textOf(fields.model),
    effort: textOf(fields.model_reasoning_effort),
  }),
  write: (choice) => ({
    model: choice.model ?? undefined,
    model_reasoning_effort: choice.effort ?? undefined,
  }),
  validate: () => [],
};

/**
 * OpenCode: `model` is `provider/model`, and a `#variant` suffix picks the reasoning variant. An
 * older file keeps the variant in its own `variant` field, or `model` is an object.
 */
export const OPENCODE_MODEL: ModelDialect = {
  keys: ["model", "variant"],
  read: (fields) => {
    const legacyVariant = textOf(fields.variant);
    const model = fields.model;
    if (isJsonObject(model)) {
      const provider = textOf(model.providerID);
      const id = textOf(model.model);
      return {
        model: provider && id ? `${provider}/${id}` : null,
        effort: textOf(model.variant) ?? legacyVariant,
      };
    }
    const text = textOf(model);
    if (!text) return NO_MODEL;
    const [id, variant] = text.split("#");
    return { model: id ?? null, effort: textOf(variant) ?? legacyVariant };
  },
  write: (choice) => ({
    model: choice.model ? `${choice.model}${choice.effort ? `#${choice.effort}` : ""}` : undefined,
    variant: undefined,
  }),
  validate: (choice) => [
    ...(choice.model && !/^[^/#]+\/[^#]+$/u.test(choice.model)
      ? [
          issue(
            "model",
            "An OpenCode model must be provider/model, such as anthropic/claude-sonnet-5-5.",
          ),
        ]
      : []),
    ...(choice.effort && !choice.model
      ? [issue("model", "OpenCode sets a reasoning variant only with a model. Pick a model.")]
      : []),
  ],
};

const ANTIGRAVITY_TIERS = ["flash", "flash_lite", "pro"];
export const ANTIGRAVITY_MODEL: ModelDialect = {
  keys: ["model"],
  read: (fields) => {
    const model = textOf(fields.model);
    return { model: model === "inherit" ? null : model, effort: null };
  },
  write: (choice) => ({ model: choice.model ?? undefined }),
  validate: (choice) => [
    ...(choice.model && !ANTIGRAVITY_TIERS.includes(choice.model)
      ? [issue("model", "An Antigravity subagent model is flash, flash_lite, or pro.")]
      : []),
    ...(choice.effort
      ? [issue("model", "Antigravity has no reasoning effort for a subagent.")]
      : []),
  ],
};

export const requireModelChoice = (choice: AgentAssetModelChoice | null): AgentAssetModelChoice =>
  choice ?? NO_MODEL;
