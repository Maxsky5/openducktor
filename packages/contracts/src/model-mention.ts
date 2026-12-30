import { z } from "zod";
import { isDefaultRuntimeProfileId } from "./runtime-profile-schemas";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "./runtime-descriptors";
import { agentModelSelectionSchema } from "./agent-session-schemas";
import { parseJsonWith } from "./json-text";

export const MODEL_DELEGATION_GUIDANCE = [
  "Use odt_start_subagent once per requested model. No substitutes, native agents or CLI.",
  "A mention with efforts is resolved. Skip lookup. Only for missing IDs or efforts use odt_list_subagent_models once by name.",
  "Choose ONE effort per model ([] means null). If the requested effort isn't listed, report it as unavailable without launching.",
  "Launch independent tasks in parallel. Split edits by file. Follow next. Never poll.",
].join(" ");

export const modelTargetSchema = agentModelSelectionSchema
  .pick({ runtimeKind: true, runtimeProfileId: true, providerId: true, modelId: true })
  .required()
  .extend({ providerId: z.string().trim().min(1), modelId: z.string().trim().min(1) });
export type ModelTarget = z.infer<typeof modelTargetSchema>;

const mentionedModelSchema = modelTargetSchema.extend({
  efforts: z.array(z.string().trim().min(1)).optional(),
});
export type MentionedModel = z.infer<typeof mentionedModelSchema>;

export const formatModelMention = (target: ModelTarget): string =>
  formatPromptModelMention({
    runtimeKind: target.runtimeKind,
    runtimeProfileId: target.runtimeProfileId,
    providerId: target.providerId,
    modelId: target.modelId,
  });

export const formatPromptModelMention = ({
  runtimeKind,
  runtimeProfileId,
  providerId,
  modelId,
  efforts,
}: MentionedModel): string =>
  "model:" + JSON.stringify({ runtimeKind, runtimeProfileId, providerId, modelId, efforts });

export type ModelMention = { start: number; end: number; target: MentionedModel };

const promptModel = mentionedModelSchema.partial({ runtimeProfileId: true }).strict();

function isJsonMember(text: string, start: number, end: number) {
  const before = text.slice(0, start).trimEnd();
  if (before.endsWith(":") && before.slice(0, -1).trimEnd().endsWith('"')) return true;
  return (before.endsWith("[") || before.endsWith(",")) && /^\s*[,\]]/.test(text.slice(end));
}

/** Parents can quote a model without the picker prefix or an explicit runtime profile. */
export function* delegatedModelObjects(text: string) {
  if (!text.includes('"runtimeKind"')) return;
  for (const match of text.matchAll(/(?:model:\s*)?(\{[^{}]*\})/g)) {
    const [source, object] = match;
    const start = match.index;
    const end = start + source.length;
    if (!object?.includes('"modelId"') || isJsonMember(text, start, end)) continue;
    const model = parseJsonWith(promptModel, object);
    if (model) yield { start, end, model };
  }
}

/** Read the compact, flat JSON emitted by the picker. Malformed references stay literal. */
export const modelMentions = (text: string): ModelMention[] => {
  if (!text.includes("model:{")) return [];
  const mentions: ModelMention[] = [];
  for (const match of text.matchAll(/model:(\{(?:"(?:[^"\\\r\n]|\\.)*"|[:,[\]])+\})/g)) {
    if (!match[1]) continue;
    const target = parseJsonWith(mentionedModelSchema, match[1]);
    if (target && formatPromptModelMention(target) === match[0]) {
      mentions.push({
        start: match.index,
        end: match.index + match[0].length,
        target,
      });
    }
  }
  return mentions;
};

export function modelMentionLabel({
  modelId,
  runtimeKind,
  runtimeProfileId,
  providerId,
}: ModelTarget): string {
  const harness = RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label;
  return [
    modelId,
    harness,
    isDefaultRuntimeProfileId(runtimeKind, runtimeProfileId) ? "Default" : runtimeProfileId,
    ...(providerId === runtimeKind ? [] : [providerId]),
  ].join(" · ");
}

export function shortenModelMentions(
  text: string,
  format: "summary" | "detail" = "detail",
): string {
  if (!text.includes("model:{")) return text;
  return splitModelMentionText(text)
    .map((part) => {
      if (part.kind === "text") return part.text;
      const { modelId, runtimeProfileId } = part.target;
      return format === "summary"
        ? `@${modelId}:${runtimeProfileId}`
        : modelMentionLabel(part.target);
    })
    .join("");
}

type ModelMentionPart =
  | { kind: "model"; start: number; target: MentionedModel }
  | { kind: "text"; start: number; text: string };

export function splitModelMentionText(text: string): ModelMentionPart[] {
  const parts: ModelMentionPart[] = [];
  let cursor = 0;
  for (const { start, end, target } of modelMentions(text)) {
    if (start > cursor)
      parts.push({ kind: "text", start: cursor, text: text.slice(cursor, start) });
    parts.push({ kind: "model", start, target });
    cursor = end;
  }
  if (cursor < text.length || !parts.length)
    parts.push({ kind: "text", start: cursor, text: text.slice(cursor) });
  return parts;
}
