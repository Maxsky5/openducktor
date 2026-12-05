import type { AgentAssetIssue, AgentAssetKind } from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import {
  errorMessage,
  type HostError,
  HostOperationError,
  HostValidationError,
} from "../../effect/host-errors";
import type {
  AgentAssetSecretValue,
  AgentAssetStore,
  AgentAssetStoreEntry,
  ResolvedAgentAssetDraft,
} from "../../ports/runtime-agent-asset-port";
import {
  copyAssetFolder,
  hashText,
  moveAssetPath,
  readAssetText,
  removeAssetPath,
} from "./asset-files";
import { type JsonObject, NativeDocumentError, parseJsonDocument } from "./native-documents";

export type StoreBase = {
  readonly level: AgentAssetStore["level"];
  readonly source: AgentAssetStore["source"];
  readonly readers: AgentAssetStore["readers"];
  readonly root: string | null;
};

export const storeId = (kind: AgentAssetKind, path: string, section = ""): string =>
  hashText(`${kind}\u0000${path}\u0000${section}`);

export const entryId = (store: Pick<AgentAssetStore, "id">, key: string): string =>
  hashText(`${store.id}\u0000${key}`);

export const issue = (field: AgentAssetIssue["field"], message: string): AgentAssetIssue => ({
  runtimeKind: null,
  field,
  message,
});

type NativeTextCheck = {
  readonly fields: JsonObject | null;
  readonly issues: AgentAssetIssue[];
};

export const nativeIssues = (
  parse: () => JsonObject,
  excluded: ReadonlyArray<string>,
): NativeTextCheck => {
  let fields: JsonObject;
  try {
    fields = parse();
  } catch (cause) {
    return { fields: null, issues: [issue("nativeText", errorMessage(cause))] };
  }
  const common = Object.keys(fields).filter((key) => excluded.includes(key));
  return {
    fields,
    issues:
      common.length === 0
        ? []
        : [
            issue(
              "nativeText",
              `Edit ${common.join(", ")} in the common fields, not in the native text.`,
            ),
          ],
  };
};

const documentError = (operation: string, path: string, cause: unknown) =>
  new HostOperationError({
    operation: `agentAssets.${operation}`,
    message:
      cause instanceof NativeDocumentError
        ? `${cause.message} Fix ${path} and reload the agent assets.`
        : `Could not read ${path}: ${errorMessage(cause)}`,
    cause,
  });

export const parseOrFail = <A>(operation: string, path: string, parse: () => A) =>
  Effect.try({ try: parse, catch: (cause) => documentError(operation, path, cause) });

export const parseOrFix = <A>(field: string, path: string, run: () => A) =>
  Effect.try({
    try: run,
    catch: (cause) =>
      new HostValidationError({
        field,
        message: `${errorMessage(cause)} Fix ${path} and reload the agent assets.`,
        cause,
      }),
  });

export const readJsonSettings = (path: string) =>
  readAssetText(path).pipe(
    Effect.flatMap((file) =>
      parseOrFix("settings", path, () => parseJsonDocument(file?.text ?? "", path)),
    ),
  );

export const SUBSTITUTION = /\{(env|file):[^}]*\}/;

export const requireText = (draft: ResolvedAgentAssetDraft) => {
  if (draft.kind === "mcp_server") throw new Error("Expected a skill or subagent draft.");
  return draft;
};

export const text = z.string().optional().catch(undefined);
export const strings = z.array(z.string()).catch([]);
export const stringMap = z
  .record(z.string(), z.string())
  .catch({})
  .transform((values): AgentAssetSecretValue[] =>
    Object.entries(values).map(([key, value]) => ({ key, value })),
  );
export const flag = z.boolean().optional().catch(undefined);

const definitionFieldsSchema = z.object({
  name: text,
  description: text,
  developer_instructions: text,
  disable: flag,
  disabled: flag,
});
export const definitionFields = (fields: JsonObject) => definitionFieldsSchema.parse(fields);
export const nonBlank = (value: string | undefined) => (value?.trim() ? value : undefined);

export const staleEntry = (path: string) =>
  new HostValidationError({
    field: "revision",
    message: `${path} changed after it was loaded. Reload the agent assets and try again.`,
  });

export const targetKey = (previous: AgentAssetStoreEntry | null, name: string) =>
  previous && (previous.name === name || previous.key === name) ? previous.key : name;

/**
 * Moves the entry for a rename, or copies the folder of a new entry from its source, then writes
 * the file. A failed write undoes the move or the copy, so the entry stays as it was.
 */
export const commitFileEntry = <A>(input: {
  root: string | null;
  move: { from: string; to: string } | null;
  copy: { from: string; to: string; skip: string } | null;
  write: Effect.Effect<A, HostError>;
}): Effect.Effect<A, HostError> => {
  const { root, move, copy, write } = input;
  if (move) {
    return moveAssetPath(move.from, move.to, root).pipe(
      Effect.andThen(write.pipe(Effect.tapError(() => moveAssetPath(move.to, move.from, root)))),
    );
  }
  if (copy) {
    return copyAssetFolder({ ...copy, root }).pipe(
      Effect.andThen(write.pipe(Effect.tapError(() => removeAssetPath(copy.to, root)))),
    );
  }
  return write;
};
