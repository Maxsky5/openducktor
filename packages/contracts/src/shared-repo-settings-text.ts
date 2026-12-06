import { z } from "zod";
import type { RepoAction } from "./config-schemas";
import {
  SHARED_SETTINGS_FILE_PATH,
  SHARED_SETTINGS_FILE_VERSION,
  sharedRepoSettingsFileSchema,
  type SharedFileProblem,
  type SharedRepoSettingsFile,
} from "./shared-repo-settings-schemas";
import { formatProblemPath, workflowProblemSchema } from "./workflow-library-schemas";

/** The values of a settings file text, or the problem that stops them. */
export type SharedSettingsTextParse =
  | { readonly ok: true; readonly values: SharedRepoSettingsFile }
  | { readonly ok: false; readonly problem: SharedFileProblem };

const versionSchema = z.object({ version: z.number() });

/** Parses a settings file text. Every problem names the field when the text has one. */
export const parseSharedSettingsText = (text: string): SharedSettingsTextParse => {
  const invalid = (problem: Omit<SharedFileProblem, "path">): SharedSettingsTextParse => ({
    ok: false,
    problem: { path: SHARED_SETTINGS_FILE_PATH, ...problem },
  });
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (cause) {
    return invalid({
      message: `${SHARED_SETTINGS_FILE_PATH} is not valid JSON. ${cause instanceof Error ? cause.message : String(cause)}`,
      nextAction: "Fix the JSON syntax, then save the file.",
    });
  }
  const version = versionSchema.safeParse(data);
  if (version.success && version.data.version > SHARED_SETTINGS_FILE_VERSION)
    return invalid({
      field: "version",
      message: `${SHARED_SETTINGS_FILE_PATH} has version ${version.data.version}, which is newer than this app supports (${SHARED_SETTINGS_FILE_VERSION}).`,
      nextAction: "Update OpenDucktor, or set a local override for each setting you need.",
    });
  const parsed = sharedRepoSettingsFileSchema.safeParse(data);
  if (parsed.success) return { ok: true, values: parsed.data };
  const [issue] = parsed.error.issues;
  if (!issue) throw new Error("The shared settings parse failed without an issue.");
  const unknownKey = issue.code === "unrecognized_keys" ? issue.keys[0] : undefined;
  // Zod paths of JSON data hold only keys and indexes.
  const path = workflowProblemSchema.shape.path.parse(issue.path);
  const field = formatProblemPath(unknownKey === undefined ? path : [...path, unknownKey]);
  const problem: Omit<SharedFileProblem, "path"> = {
    message: field
      ? `${SHARED_SETTINGS_FILE_PATH} has an invalid value at ${field}: ${issue.message}`
      : `${SHARED_SETTINGS_FILE_PATH} is invalid: ${issue.message}`,
    nextAction: field
      ? `Correct ${field}, or remove it to use the local value.`
      : "Correct the file, then save it.",
  };
  if (field) problem.field = field;
  return invalid(problem);
};

const FILE_KEYS = sharedRepoSettingsFileSchema.keyof().options;

/** An action with its fields in a fixed order. `satisfies` fails when the action gets a new field. */
const canonicalAction = (action: RepoAction) =>
  ({
    id: action.id,
    icon: action.icon,
    name: action.name,
    command: action.command,
    runOnWorktreeCreate: action.runOnWorktreeCreate,
    waitBeforeAgentStart: action.waitBeforeAgentStart,
  }) satisfies RepoAction;

/**
 * Stable file text: top-level keys in schema order, action fields in a fixed order, two-space
 * indents, and a final line break. It does not check the values, so a draft with an invalid value
 * keeps it for the user to fix.
 */
export const formatSharedSettingsFile = (file: SharedRepoSettingsFile): string => {
  const ordered = { ...file, actions: file.actions?.map(canonicalAction) };
  return `${JSON.stringify(Object.fromEntries(FILE_KEYS.map((key) => [key, ordered[key]])), null, 2)}\n`;
};
