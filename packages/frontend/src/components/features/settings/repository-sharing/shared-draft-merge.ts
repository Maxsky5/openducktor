import { isJsonObject, jsonValuesEqual, type JsonValue } from "@openducktor/contracts";

/** The conflict field of a draft or file that does not parse, so its fields are unknown. */
const WHOLE_FILE = "the whole file";

/** How a draft with edits follows a file that changed in the repository. */
export type SharedDraftRebase =
  | { readonly kind: "merged"; readonly text: string }
  /** The paths of the fields that both sides changed in different ways, or the whole file. */
  | { readonly kind: "conflict"; readonly fields: readonly string[] };

const mergeAt = (
  base: JsonValue,
  mine: JsonValue,
  theirs: JsonValue,
  path: readonly string[],
  conflicts: string[],
): JsonValue => {
  if (jsonValuesEqual(mine, theirs)) return mine;
  if (jsonValuesEqual(mine, base)) return theirs;
  if (jsonValuesEqual(theirs, base)) return mine;
  if (isJsonObject(mine) && isJsonObject(theirs)) {
    const baseObject = isJsonObject(base) ? base : {};
    const merged: Record<string, JsonValue> = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const value = mergeAt(baseObject[key], mine[key], theirs[key], [...path, key], conflicts);
      if (value !== undefined) merged[key] = value;
    }
    return merged;
  }
  conflicts.push(path.join(".") || WHOLE_FILE);
  return mine;
};

const parseJson = (text: string): { ok: true; value: JsonValue } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
};

/**
 * Applies the edits of `draft` since `base` to `latest`. A field that one side changed takes that
 * change. A field that both sides changed in different ways is a conflict. When a text is not
 * valid JSON, the whole file is one conflict.
 */
export const rebaseSharedDraft = (
  base: string,
  draft: string,
  latest: string,
): SharedDraftRebase => {
  const [baseValue, mine, theirs] = [parseJson(base), parseJson(draft), parseJson(latest)];
  if (!baseValue.ok || !mine.ok || !theirs.ok) return { kind: "conflict", fields: [WHOLE_FILE] };
  const conflicts: string[] = [];
  const merged = mergeAt(baseValue.value, mine.value, theirs.value, [], conflicts);
  if (conflicts.length > 0) return { kind: "conflict", fields: conflicts };
  return { kind: "merged", text: `${JSON.stringify(merged, null, 2)}\n` };
};
