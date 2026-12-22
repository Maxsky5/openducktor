import { z } from "zod";
import { isDefaultRuntimeProfileId } from "./runtime-profile-schemas";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "./runtime-descriptors";
import { agentModelSelectionSchema } from "./agent-session-schemas";

export const MODEL_DELEGATION_GUIDANCE =
  "When delegating to model:{...}, pass each exact object as model to odt_start_subagent, plus variant for the effort. If you don't know the efforts, omit variant and the error lists them. Skip discovery and native subagents. Use mode 'wait' for immediate answers. After a timeout, question reply or follow-up, don't fetch the result. End your turn or do other work. It arrives automatically.";

export const modelTargetSchema = agentModelSelectionSchema
  .pick({ runtimeKind: true, runtimeProfileId: true, providerId: true, modelId: true })
  .required()
  .extend({ providerId: z.string().trim().min(1), modelId: z.string().trim().min(1) });
export type ModelTarget = z.infer<typeof modelTargetSchema>;

export const formatModelMention = ({
  runtimeKind,
  runtimeProfileId,
  providerId,
  modelId,
}: ModelTarget): string =>
  "model:" + JSON.stringify({ runtimeKind, runtimeProfileId, providerId, modelId });

export type ModelMention = { start: number; end: number; target: ModelTarget };

const promptModel = modelTargetSchema.partial({ runtimeProfileId: true }).strict();

function parseModelJson<T>(source: string, schema: z.ZodType<T>) {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return null;
  }
  const result = schema.safeParse(value);
  return result.success ? result.data : null;
}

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
    const model = parseModelJson(object, promptModel);
    if (model) yield { start, end, model };
  }
}

/** Read the compact, flat JSON emitted by the picker. Malformed references stay literal. */
export const modelMentions = (text: string): ModelMention[] => {
  if (!text.includes("model:{")) return [];
  const mentions: ModelMention[] = [];
  for (const match of text.matchAll(/model:(\{(?:"(?:[^"\\\r\n]|\\.)*"|[:,])+\})/g)) {
    if (!match[1]) continue;
    const target = parseModelJson(match[1], modelTargetSchema);
    if (target && formatModelMention(target) === match[0]) {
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
  | { kind: "model"; start: number; target: ModelTarget }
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
