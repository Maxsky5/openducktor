import type {
  RepoAction,
  RepoActions,
  RepoSharedSettingsReview,
  SettingsRepoConfig,
} from "@openducktor/contracts";
import { runnerWorkspaceKey } from "@openducktor/core";
import { type ReactElement, useEffect, useRef } from "react";
import {
  runnerActionsOf,
  runnerDefaultActionId,
} from "@openducktor/frontend-core/queries/checkout-overrides";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { parseHookLines } from "@/state/read-models/settings-read-model";
import type { SettingsContentFocusRequest } from "./settings-deep-link";
import { SharingControl, SharingHint } from "./repository-sharing/sharing-control";
import { RepoActionsList } from "./settings-repo-actions-list";
import { copyPathErrors } from "./settings-repository-copy-paths";
import { setDefaultRepoAction } from "./repo-actions-draft";
import {
  type RepositoryRunner,
  RepositoryRunnerOffline,
  RunnerActions,
  RunnerList,
  type RunnerValues,
  useRepositoryRunnerReview,
} from "./settings-repository-runner";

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

/** The default of the workspace actions and the runner actions: an unsaved choice, else the saved one. */
const shownDefaultActionId = (
  { items, defaultActionId }: RepoActions,
  runnerActions: readonly RepoAction[],
  review: RepoSharedSettingsReview | undefined,
): string | null => {
  const chosenId = defaultActionId ?? review?.local.defaultActionId ?? null;
  if ([...items, ...runnerActions].some(({ id }) => id === chosenId)) return chosenId;
  return (review && runnerDefaultActionId(review)) ?? items[0]?.id ?? null;
};

export function RepositoryScriptsSection({
  selectedRepoConfig,
  repositoryRunner = null,
  loadingState,
  focusRequest = null,
  onFocusRequestHandled,
  onUpdateSelectedRepoConfig,
}: RepositoryScriptsSectionProps): ReactElement {
  const review = useRepositoryRunnerReview(repositoryRunner);
  const actionsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focusRequest?.kind !== "repository-actions" || !actionsRef.current) return;
    actionsRef.current.scrollIntoView({ block: "start" });
    onFocusRequestHandled?.(focusRequest);
  }, [focusRequest, onFocusRequestHandled]);

  const isDisabled = loadingState.isLoadingSettings || loadingState.isSaving;
  const { actions } = selectedRepoConfig;
  const updateActions = (updater: (current: RepoActions) => RepoActions) =>
    onUpdateSelectedRepoConfig((repoConfig) => ({
      ...repoConfig,
      actions: updater(repoConfig.actions),
    }));
  const runnerValues =
    repositoryRunner && review
      ? { runner: repositoryRunner.runner, disabled: repositoryRunner.disabled, review }
      : null;
  const runnerActions = review ? runnerActionsOf(review) : [];
  const defaultActionId = shownDefaultActionId(actions, runnerActions, review);
  const withWorktrees = hasRepository(selectedRepoConfig);

  return (
    <div className="grid gap-4 p-4">
      {repositoryRunner && (
        <RepositoryRunnerOffline runner={repositoryRunner.runner} review={review} />
      )}
      <div ref={actionsRef} id="repository-actions">
        <RepoActionsList
          actions={actions}
          defaultActionId={defaultActionId}
          isDisabled={isDisabled}
          withWorktrees={withWorktrees}
          onUpdateActions={updateActions}
          runnerActions={
            runnerValues && runnerActions.length > 0 ? (
              <RunnerActions
                key={runnerWorkspaceKey(runnerValues.review)}
                {...runnerValues}
                actions={runnerActions}
                defaultActionId={defaultActionId}
                onDefaultChange={(id) =>
                  updateActions((current) => setDefaultRepoAction(current, id))
                }
              />
            ) : null
          }
        />
      </div>

      {withWorktrees && (
        <>
          <RepositoryBeforeWorktreeRemovalScriptSection
            isDisabled={isDisabled}
            beforeWorktreeRemovalHooks={selectedRepoConfig.hooks.beforeWorktreeRemoval}
            runnerValues={runnerValues}
            onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
          />

          <RepositoryWorktreeCopyPathsSection
            isDisabled={isDisabled}
            worktreeCopyPaths={selectedRepoConfig.worktreeCopyPaths}
            runnerValues={runnerValues}
            onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
          />
        </>
      )}
    </div>
  );
}

function RepositoryBeforeWorktreeRemovalScriptSection({
  isDisabled,
  beforeWorktreeRemovalHooks,
  runnerValues,
  onUpdateSelectedRepoConfig,
}: {
  isDisabled: boolean;
  runnerValues: RunnerValues | null;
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
      {runnerValues && (
        <RunnerList
          key={runnerWorkspaceKey(runnerValues.review)}
          {...runnerValues}
          name="beforeWorktreeRemoval"
        />
      )}
      <SharingHint target={BEFORE_REMOVAL} />
    </div>
  );
}

function RepositoryWorktreeCopyPathsSection({
  isDisabled,
  worktreeCopyPaths,
  runnerValues,
  onUpdateSelectedRepoConfig,
}: {
  isDisabled: boolean;
  runnerValues: RunnerValues | null;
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
      {runnerValues && (
        <RunnerList
          key={runnerWorkspaceKey(runnerValues.review)}
          {...runnerValues}
          name="worktreeCopyPaths"
        />
      )}
      <SharingHint target={COPY_PATHS} />
    </div>
  );
}
