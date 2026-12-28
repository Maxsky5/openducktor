import type { GitChangeGroup } from "@openducktor/contracts";
import { wholeFileChangeReason } from "@openducktor/core";
import { type LucideIcon, Minus, Plus } from "lucide-react";
import type { GitChangeIntent } from "@openducktor/frontend-core/git/contracts";
import { gitChangeIntentKey } from "@openducktor/frontend-core/git/model/git-change-intent";
import type { GitFileDiffView } from "@openducktor/frontend-core/git/use-git-file-patches";

/** Write actions of one local group. Branch changes and conflicts have none. */
export type GitFileRowActions = {
  group: GitChangeGroup;
  /** Why the actions cannot run now, or null when they can. */
  disabledReason: string | null;
  onChange: (intent: GitChangeIntent) => void;
};

/** Why the chunks of a file have no own actions, or null when they have. */
export function chunkActionUnavailableReason(diff: GitFileDiffView): string | null {
  if (diff.patchRead?.kind === "ready" && diff.patchRead.truncated) {
    return "Stage, unstage, or discard the whole file.";
  }
  const wholeFileReason = wholeFileChangeReason(diff);
  if (wholeFileReason) return wholeFileReason;
  return /^@@ /mu.test(diff.diff)
    ? null
    : "This change has no text chunks, for example a binary file.";
}

/** The action that moves content of a group to the other group. */
export const GROUP_TOGGLE = {
  unstaged: { action: "stage", label: "Stage", icon: Plus },
  staged: { action: "unstage", label: "Unstage", icon: Minus },
} satisfies Record<
  GitChangeGroup,
  { action: "stage" | "unstage"; label: string; icon: LucideIcon }
>;

/** Identifies an open diff of one list, because one path can show in two lists. */
export const listFileKey = (listKey: string, filePath: string): string =>
  JSON.stringify([listKey, filePath]);

export const fileIntent = (
  actions: Pick<GitFileRowActions, "group">,
  action: GitChangeIntent["action"],
  filePath: string,
): GitChangeIntent => ({ action, group: actions.group, selection: { kind: "file", filePath } });

/**
 * The file action of `filePath` that runs now, or null. A row compares this one value, so a change
 * of another file does not draw the row again.
 */
export function runningFileAction(
  group: GitChangeGroup,
  filePath: string,
  changingKey: string | null,
): GitChangeIntent["action"] | null {
  if (changingKey === null) return null;
  for (const action of [GROUP_TOGGLE[group].action, "discard"] as const) {
    if (gitChangeIntentKey(fileIntent({ group }, action, filePath)) === changingKey) return action;
  }
  return null;
}

export const discardFileLabel = (group: GitChangeGroup): string =>
  group === "staged" ? "Discard staged changes" : "Discard unstaged changes";
