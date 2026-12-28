// The words and the values of the shared settings of a repository: repository-control.tsx,
// repository-sharing-scope.tsx, sharing-control.tsx, shared-setting-text.ts, and
// trust-review-dialog.tsx in packages/frontend/src/components/features.
import { type ModelChoice, modelName, RUNTIME_LABELS } from "../../sample/models";

/** Where a setting takes its value from, for the statuses that the scenes show. */
export type SharingStatus = "local" | "shared" | "untrusted";

/** The labels of STATUS_LOOK in repository-control.tsx. */
export const SHARING_LABELS = {
  local: "Save in repository",
  shared: "In repository",
  untrusted: "In repository",
} as const satisfies Record<SharingStatus, string>;

/** The two models that a card of the Agents section shares, by their field of the file. */
export type ModelSetting = "defaultModel" | "namingModel";

/** What a card shows: its status, and its model. Null shows Select a model. */
export type SharedModelView = { status: SharingStatus; value: ModelChoice | null };

/** The words of the cards. */
export const SHARED_MODEL_TEXT = {
  defaultModel: {
    title: "Default model",
    description: "Used for new sessions and for task sessions that have no role default.",
  },
  namingModel: {
    title: "Naming model",
    description:
      "Names chats, side chats and branches. Without a model, chats and side chats use the first message as the title. Task branches use the task title, and new chat worktrees need a name.",
  },
  clear: "Clear",
  empty: "Select a model",
  review: "Review and trust",
} as const;

/** The text of a model value: the runtime, the model, and the effort, as `names.model` joins them. */
export const modelValueText = (value: ModelChoice): string =>
  [RUNTIME_LABELS[value.runtime], modelName(value), value.effort].filter(Boolean).join(" · ");

/** The line under the field of a setting while the checkout has no trust. */
export const repositoryValueText = (value: ModelChoice): string =>
  `Repository value: ${modelValueText(value)}. Trust the repository to use it.`;

/** The banner over the repository settings, before and after the trust. */
export const TRUST_NOTICE_TEXT = {
  review: {
    title: "Review the settings of this repository",
    description:
      "This repository has shared settings and commands. OpenDucktor uses them after you trust the repository.",
    action: "Review and trust",
  },
  trusted: {
    title: "Trusted repository",
    description: "OpenDucktor uses the settings and workflows saved in this repository.",
    action: "Revoke trust",
  },
} as const;
export type TrustState = keyof typeof TRUST_NOTICE_TEXT;

/** The words of the trust review. */
export const TRUST_DIALOG_TEXT = {
  description:
    "OpenDucktor then uses the settings and workflows of this repository and can run its commands.",
  settings: "Settings",
  warning: "Trust only repositories that you know. Commands run on your computer.",
  cancel: "Cancel",
  confirm: "Trust repository",
} as const;
export const trustTitle = (workspace: string): string => `Trust ${workspace}?`;
