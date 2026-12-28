import type { SettingsRepoConfig } from "@openducktor/contracts";
import { type ReactElement, useContext, useEffect, useRef } from "react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { parseHookLines } from "@/state/read-models/settings-read-model";
import type { SettingsContentFocusRequest } from "./settings-deep-link";
import { RepositorySharingContext } from "./repository-sharing/repository-sharing-context";
import { SharingControl, SharingHint } from "./repository-sharing/sharing-control";
import { RepoActionsList } from "./settings-repo-actions-list";
import { copyPathErrors } from "./settings-repository-copy-paths";
import { type RepositoryRunner, RepositoryRunnerValues } from "./settings-repository-runner";

const BEFORE_REMOVAL = { name: "beforeWorktreeRemoval" } as const;
const COPY_PATHS = { name: "worktreeCopyPaths" } as const;
const COPY_PATH_ERRORS_ID = "repo-worktree-copy-path-errors";

type RepositoryScriptsSectionProps = {
  selectedRepoConfig: SettingsRepoConfig;
  /** The runner that can have its own values. Null for a repository without a linked runner. */
  repositoryRunner?: RepositoryRunner | null;
  loadingState: {
    isLoadingSettings: boolean;
    isSaving: boolean;
  };
  focusRequest?: SettingsContentFocusRequest | null | undefined;
  onFocusRequestHandled?: ((request: SettingsContentFocusRequest) => void) | undefined;
  onUpdateSelectedRepoConfig: (
    updater: (current: SettingsRepoConfig) => SettingsRepoConfig,
  ) => void;
};

type UpdateSelectedRepoConfig = RepositoryScriptsSectionProps["onUpdateSelectedRepoConfig"];

export function RepositoryScriptsSection({
  selectedRepoConfig,
  repositoryRunner = null,
  loadingState,
  focusRequest = null,
  onFocusRequestHandled,
  onUpdateSelectedRepoConfig,
}: RepositoryScriptsSectionProps): ReactElement {
  const review = useContext(RepositorySharingContext)?.sharing.review;
  const actionsRef = useRef<HTMLDivElement>(null);
  const handledFocusRequestRef = useRef<SettingsContentFocusRequest | null>(null);

  useEffect(() => {
    if (
      focusRequest?.kind !== "repository-actions" ||
      focusRequest === handledFocusRequestRef.current ||
      !actionsRef.current
    ) {
      return;
    }

    actionsRef.current.scrollIntoView({ block: "start" });
    handledFocusRequestRef.current = focusRequest;
    onFocusRequestHandled?.(focusRequest);
  }, [focusRequest, onFocusRequestHandled]);

  const isDisabled = loadingState.isLoadingSettings || loadingState.isSaving;

  return (
    <div className="grid gap-4 p-4">
      {repositoryRunner && <RepositoryRunnerValues {...repositoryRunner} review={review} />}
      <div ref={actionsRef} id="repository-actions">
        <RepoActionsList
          actions={selectedRepoConfig.actions}
          activeDefaultId={review?.effective.actions.defaultActionId ?? null}
          isDisabled={isDisabled}
          onUpdateActions={(updater) =>
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              actions: updater(repoConfig.actions),
            }))
          }
        />
      </div>

      <RepositoryBeforeWorktreeRemovalScriptSection
        isDisabled={isDisabled}
        beforeWorktreeRemovalHooks={selectedRepoConfig.hooks.beforeWorktreeRemoval}
        onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
      />

      <RepositoryWorktreeCopyPathsSection
        isDisabled={isDisabled}
        worktreeCopyPaths={selectedRepoConfig.worktreeCopyPaths}
        onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
      />
    </div>
  );
}

function RepositoryBeforeWorktreeRemovalScriptSection({
  isDisabled,
  beforeWorktreeRemovalHooks,
  onUpdateSelectedRepoConfig,
}: {
  isDisabled: boolean;
  beforeWorktreeRemovalHooks: string[];
  onUpdateSelectedRepoConfig: UpdateSelectedRepoConfig;
}): ReactElement {
  return (
    <div className="grid gap-2">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <Label htmlFor="repo-before-worktree-removal-hooks">
          Before worktree removal script (one command per line)
        </Label>
        <SharingControl target={BEFORE_REMOVAL} label="Before worktree removal script" />
      </div>
      <p id="repo-before-worktree-removal-hooks-help" className="text-xs text-muted-foreground">
        Runs in the task worktree right before OpenDucktor removes it. A failed command stops the
        removal.
      </p>
      <Textarea
        id="repo-before-worktree-removal-hooks"
        aria-describedby="repo-before-worktree-removal-hooks-help"
        rows={4}
        value={beforeWorktreeRemovalHooks.join("\n")}
        disabled={isDisabled}
        onChange={(event) => {
          const beforeWorktreeRemoval = parseHookLines(event.currentTarget.value);
          onUpdateSelectedRepoConfig((repoConfig) => ({
            ...repoConfig,
            hooks: { ...repoConfig.hooks, beforeWorktreeRemoval },
          }));
        }}
      />
      <SharingHint target={BEFORE_REMOVAL} />
    </div>
  );
}

function RepositoryWorktreeCopyPathsSection({
  isDisabled,
  worktreeCopyPaths,
  onUpdateSelectedRepoConfig,
}: {
  isDisabled: boolean;
  worktreeCopyPaths: string[];
  onUpdateSelectedRepoConfig: UpdateSelectedRepoConfig;
}): ReactElement {
  const errors = copyPathErrors(worktreeCopyPaths);
  return (
    <div className="grid gap-2">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <Label htmlFor="repo-worktree-copy-paths">
          Files copied to worktrees (one path per line)
        </Label>
        <SharingControl target={COPY_PATHS} label="Files copied to worktrees" />
      </div>
      <Textarea
        id="repo-worktree-copy-paths"
        rows={4}
        value={worktreeCopyPaths.join("\n")}
        disabled={isDisabled}
        aria-invalid={errors.length > 0}
        aria-describedby={errors.length > 0 ? COPY_PATH_ERRORS_ID : undefined}
        onChange={(event) => {
          const worktreeCopyPathsInput = event.currentTarget.value;
          onUpdateSelectedRepoConfig((repoConfig) => ({
            ...repoConfig,
            worktreeCopyPaths: parseHookLines(worktreeCopyPathsInput),
          }));
        }}
      />
      {errors.length > 0 ? (
        <ul id={COPY_PATH_ERRORS_ID} className="grid gap-1 text-xs text-destructive-muted">
          {errors.map(({ path, problem }) => (
            <li key={path} className="break-all">
              <code className="font-mono">{path}</code>: {problem}
            </li>
          ))}
        </ul>
      ) : null}
      <SharingHint target={COPY_PATHS} />
    </div>
  );
}
