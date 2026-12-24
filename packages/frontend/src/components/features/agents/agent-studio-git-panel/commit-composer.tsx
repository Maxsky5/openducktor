import {
  ShortcutScope,
  ShortcutText,
  useShortcutTitle,
} from "@/features/shortcuts/shortcut-controls";
import { GitCommitHorizontal, LoaderCircle } from "lucide-react";

import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import { useRef, type KeyboardEvent, memo, type ReactElement, useId } from "react";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { GitActionErrorKind, GitCommitMode } from "@openducktor/frontend-core/git/contracts";
import { GitNotice } from "@/features/git-notices/git-notice";
import { isApplePlatform } from "@/lib/device-platform";
import { plural } from "@openducktor/frontend-core/lib/plural";
import { cn } from "@/lib/utils";
import {
  clearSubmittedCommitMessage,
  useGitPanelViewField,
  useGitPanelViewUpdate,
} from "./git-panel-view-store";

export type CommitComposerProps = {
  /** The Git context that owns the draft. */
  contextKey: string;
  stagedFileCount: number;
  changedFileCount: number;
  hasConflicts: boolean;
  committingMode: GitCommitMode | null;
  /** Why no Git write can start now, or null when one can. */
  blockedReason: string | null;
  commitError: string | null;
  onDismissError: (action: GitActionErrorKind) => void;
  commit: ((mode: GitCommitMode, message: string) => Promise<boolean>) | null;
};

/** The announced status of a running commit, by mode. */
const PENDING_STATUS = {
  staged: "Committing staged changes",
  all: "Committing all changes",
} satisfies Record<GitCommitMode, string>;

/**
 * One line: the message and the Commit button. Enter commits the staged changes, and Cmd or Ctrl
 * with Enter stages every change and commits it.
 */
export const CommitComposer = memo(function CommitComposer({
  contextKey,
  stagedFileCount,
  changedFileCount,
  hasConflicts,
  committingMode,
  blockedReason,
  commitError,
  onDismissError,
  commit,
}: CommitComposerProps): ReactElement {
  // The composer reads only its draft, so other view changes do not render it.
  const message = useGitPanelViewField(contextKey, "commitMessage");
  const updateView = useGitPanelViewUpdate(contextKey);
  const hintId = `${useId()}-hint`;
  const isCommitting = committingMode !== null;
  const modifier = isApplePlatform() ? "⌘" : "Ctrl";
  const input: CommitInput = {
    canCommit: commit !== null && !isCommitting,
    blockedReason,
    message,
    hasConflicts,
    stagedFileCount,
    changedFileCount,
    modifier,
  };
  const reasons = {
    staged: commitBlockedReason("staged", input),
    all: commitBlockedReason("all", input),
  } satisfies Record<GitCommitMode, string | null>;

  const submit = async (mode: GitCommitMode): Promise<void> => {
    if (reasons[mode] !== null || !commit) return;
    const submitted = message;
    if (await commit(mode, submitted)) clearSubmittedCommitMessage(contextKey, submitted);
  };
  const root = useRef<HTMLDivElement>(null);
  const shortcutOwner = useLocalShortcuts(
    root,
    [
      {
        id: "git-commit-staged" as const,
        run: () => {
          void submit("staged");
        },
        disabledReason: reasons.staged,
      },
      {
        id: "git-commit-all" as const,
        run: () => {
          void submit("all");
        },
        disabledReason: reasons.all,
      },
    ],
    "[data-git-view]",
  );
  const allShortcutTitle = useShortcutTitle(
    "git-commit-all",
    `Commit all changes (${modifier}+Enter)`,
    reasons.all === null,
    shortcutOwner,
  );
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // Enter also confirms text from an input method. That must not commit.
    if (event.nativeEvent.isComposing || event.key !== "Enter") return;
    event.preventDefault();
    void submit(event.metaKey || event.ctrlKey ? "all" : "staged");
  };

  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <div
        className="shrink-0 border-t border-border px-2 py-2"
        ref={root}
        data-testid="agent-studio-git-commit-form"
      >
        <div
          // One input group: the field and the Commit button share one border, height, and focus.
          className="flex h-8 min-w-0 items-stretch overflow-hidden rounded-md border border-input bg-card shadow-sm transition-colors has-[input:focus-visible]:border-ring"
          data-testid="agent-studio-git-commit-input-group"
        >
          <Input
            embedded
            value={message}
            disabled={isCommitting || commit === null}
            placeholder={`Commit message (${modifier}+Enter commits all)`}
            title={allShortcutTitle}
            aria-label="Commit message"
            aria-describedby={hintId}
            className="h-full min-w-0 flex-1 px-2.5 text-xs"
            data-testid="agent-studio-git-commit-message-input"
            onKeyDown={onKeyDown}
            onChange={(event) => {
              const commitMessage = event.currentTarget.value;
              updateView(() => ({ commitMessage }));
            }}
          />
          <Tooltip>
            <TooltipTrigger asChild>
              {/* A disabled button gets no pointer events, so the wrapper shows its tooltip. */}
              <span className="flex shrink-0 border-l border-input">
                <button
                  type="button"
                  // A disabled Commit keeps the primary color, dimmed like every disabled button.
                  className={cn(
                    "flex h-full w-9 items-center justify-center bg-primary text-primary-foreground outline-none transition-colors",
                    "enabled:hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-primary-foreground/70 focus-visible:ring-inset",
                    "disabled:cursor-not-allowed disabled:opacity-50",
                  )}
                  aria-label="Commit staged changes"
                  disabled={reasons.staged !== null}
                  onClick={() => void submit("staged")}
                  data-testid="agent-studio-git-commit-submit-button"
                >
                  {isCommitting ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <GitCommitHorizontal className="size-4" />
                  )}
                </button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" align="end">
              <p>
                <ShortcutText id="git-commit-staged" available={reasons.staged === null}>
                  {reasons.staged ?? `Commit ${plural(stagedFileCount, "staged file")}`}
                </ShortcutText>
              </p>
            </TooltipContent>
          </Tooltip>
        </div>
        <p id={hintId} className="sr-only" data-testid="agent-studio-git-commit-hint">
          {composerHint(input)}
        </p>
        <span role="status" className="sr-only" data-testid="agent-studio-git-commit-status">
          {committingMode ? PENDING_STATUS[committingMode] : ""}
        </span>
        {commitError ? (
          <GitNotice
            tone="error"
            text={commitError}
            testId="agent-studio-git-commit-error"
            className="mt-1.5 rounded-md border-b-0 px-2"
            onDismiss={() => onDismissError("commit")}
          />
        ) : null}
      </div>
    </ShortcutScope>
  );
});

type CommitInput = {
  /** False while a commit runs or when the panel cannot commit. */
  canCommit: boolean;
  blockedReason: string | null;
  message: string;
  hasConflicts: boolean;
  stagedFileCount: number;
  changedFileCount: number;
  /** The key that commits all changes with Enter: ⌘ or Ctrl. */
  modifier: string;
};

/** Why a commit of `mode` cannot start now, or null when it can. */
function commitBlockedReason(mode: GitCommitMode, input: CommitInput): string | null {
  if (input.blockedReason) return input.blockedReason;
  if (!input.canCommit) return "Wait for the current commit to finish.";
  // Git records no commit while a path is unmerged, in either mode.
  if (input.hasConflicts) return "Resolve the conflicted files first.";
  if (mode === "staged" && input.stagedFileCount === 0) {
    return input.changedFileCount > 0
      ? `Nothing is staged. Stage files, or press ${input.modifier}+Enter to commit all changes.`
      : "Nothing is staged.";
  }
  if (mode === "all" && input.changedFileCount === 0) return "No changes to commit.";
  if (input.message.trim().length === 0) return "Write a commit message.";
  return null;
}

/** The screen reader description of the field. */
function composerHint(input: CommitInput): string {
  if (input.blockedReason) return input.blockedReason;
  if (input.hasConflicts) return "Resolve the conflicted files before you commit.";
  const all = `${input.modifier}+Enter stages and commits all ${plural(input.changedFileCount, "changed file")}.`;
  if (input.stagedFileCount > 0) {
    return `Enter commits ${plural(input.stagedFileCount, "staged file")}. ${all}`;
  }
  if (input.changedFileCount > 0) return `Nothing is staged. ${all}`;
  return "No changes to commit.";
}
