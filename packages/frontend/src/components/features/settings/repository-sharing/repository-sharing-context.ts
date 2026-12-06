import {
  sharedWorkflowFilePath,
  type SharedSettingTarget,
  type WorkflowOrigin,
} from "@openducktor/contracts";
import { createContext, useContext } from "react";
import type { SharedSettingNames } from "./shared-setting-text";
import type { SelectedRepositorySharing } from "./use-repository-sharing";

type RepositorySharingContextValue = {
  readonly sharing: SelectedRepositorySharing;
  /** True while Settings saves, so no sharing action runs. */
  readonly disabled: boolean;
  readonly openTrustReview: () => void;
  /** The labels that the setting texts show in place of IDs. */
  readonly names: SharedSettingNames;
};

/** The sharing of the repository that Repository settings edit. Null outside them. */
export const RepositorySharingContext = createContext<RepositorySharingContextValue | null>(null);

const sharedSettingOf = (
  context: RepositorySharingContextValue | null,
  target: SharedSettingTarget,
) => {
  const setting = context?.sharing.setting(target) ?? null;
  const review = context?.sharing.review;
  if (!context || !setting || !review) return null;
  return {
    ...setting,
    review,
    disabled: context.disabled,
    openTrustReview: context.openTrustReview,
    names: context.names,
  };
};

/** The sharing of one setting, as `useSharedSetting` gives it. */
export type SharedSetting = NonNullable<ReturnType<typeof sharedSettingOf>>;

/**
 * The sharing of one setting of the selected repository. Null outside Repository settings, on a
 * host without shared files, and while the review of the shared files loads.
 */
export const useSharedSetting = (target: SharedSettingTarget): SharedSetting | null =>
  sharedSettingOf(useContext(RepositorySharingContext), target);

/** `useSharedSetting` for a list of settings, such as the actions of the actions list. */
export const useSharedSettings = (): ((target: SharedSettingTarget) => SharedSetting | null) => {
  const context = useContext(RepositorySharingContext);
  return (target) => sharedSettingOf(context, target);
};

/** The workflow files of the checkout of the selected repository, as the role rows read them. */
export type RepositoryWorkflowFiles = {
  /**
   * True when the checkout has a file of the repository workflow `authoredWorkflowId`: a valid
   * file that declares it, or a file that cannot be read at the path that a save gives it.
   */
  readonly has: (authoredWorkflowId: string) => boolean;
  /** True when the shared settings file sets the setting. */
  readonly sets: (target: SharedSettingTarget) => boolean;
};

/**
 * The workflow files of the selected repository. Null outside Repository settings, on a host
 * without shared files, and while the review of the shared files loads.
 */
export const useRepositoryWorkflowFiles = (): RepositoryWorkflowFiles | null => {
  const context = useContext(RepositorySharingContext);
  const review = context?.sharing.review;
  if (!context || !review) return null;
  const declared = new Set(
    review.workflows.flatMap((file) => (file.state === "valid" ? [file.authoredWorkflowId] : [])),
  );
  const paths = new Set(review.workflows.map(({ path }) => path));
  return {
    has: (authoredWorkflowId) =>
      declared.has(authoredWorkflowId) || paths.has(sharedWorkflowFilePath(authoredWorkflowId)),
    sets: (target) => context.sharing.setting(target)?.repositoryValue !== undefined,
  };
};

/** The line under a workflow, or a role of a workflow, whose file left the checkout. */
export const WORKFLOW_GONE_TEXT = "Workflow no longer in the repository";

/**
 * Whether Repository settings list a workflow, or a role that it bundles, and whether its file left
 * the checkout. Tasks keep older repository workflows, so the catalog has workflows whose files
 * left the checkout. Such a workflow shows only while it has a local value or one of its `targets`
 * has a repository value, so that the user can clear it, and it shows as gone. A host workflow shows, and
 * every workflow shows while `files` is null. Null when the workflow does not show.
 */
export const repositoryWorkflowListing = (
  origin: WorkflowOrigin | undefined,
  files: RepositoryWorkflowFiles | null,
  {
    targets,
    hasLocalValue,
  }: {
    /** The settings of the workflow that the screen edits. */
    readonly targets: readonly SharedSettingTarget[];
    /** True when the local settings set one of `targets`. */
    readonly hasLocalValue: boolean;
  },
): { readonly workflowGone: boolean } | null => {
  if (!origin || !files || files.has(origin.authoredWorkflowId)) return { workflowGone: false };
  const configured = hasLocalValue || targets.some((target) => files.sets(target));
  return configured ? { workflowGone: true } : null;
};
