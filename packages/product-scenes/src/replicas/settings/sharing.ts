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

/** The two models that the scenes share, by their field of the file. */
export type ModelSetting = "defaultModel" | "namingModel";

/** What a row shows: its status, and the own model of the repository. Null shows Off. */
export type SharedModelView = { status: SharingStatus; value: ModelChoice | null };

/** The words of the models table. */
export const MODEL_TABLE_TEXT = {
  title: "Default models",
  defaultModel: { title: "Default model", detail: undefined },
  namingModel: { title: "Naming model", detail: "Names chats and branches." },
  clear: "Clear",
  off: "Off",
  review: "Review and trust",
  source: { repository: "Repository", file: "Shared file" },
} as const;

/** The line that names the level of a model. */
export const modelSourceText = ({ status, value }: SharedModelView): string => {
  if (!value) return `Source: ${MODEL_TABLE_TEXT.off}`;
  const { repository, file } = MODEL_TABLE_TEXT.source;
  return `Source: ${status === "shared" ? file : repository}`;
};

/** The text of a model value: the runtime, the model, and the effort, as `names.model` joins them. */
export const modelValueText = (value: ModelChoice): string =>
  [RUNTIME_LABELS[value.runtime], modelName(value), value.effort].filter(Boolean).join(" · ");

/** The line under the field of a setting while the checkout has no trust. */
export const repositoryValueText = (value: ModelChoice): string =>
  `Repository value: ${modelValueText(value)}. Trust the repository to use it.`;

/** The line over the repository settings, before and after the trust. */
export const TRUST_NOTICE_TEXT = {
  review: {
    title: "Shared settings and workflows are off",
    action: "Review and trust",
  },
  trusted: {
    title: "Trusted repository",
    action: "Revoke trust",
  },
} as const;
export type TrustState = keyof typeof TRUST_NOTICE_TEXT;

/** The words of the trust review. */
export const TRUST_DIALOG_TEXT = {
  description:
    "OpenDucktor then uses the settings and workflows of this repository and can run its commands.",
  settings: "Settings",
  settingsFile: "Complete settings file",
  warning: "Trust only repositories that you know.",
  cancel: "Cancel",
  confirm: "Trust repository",
} as const;
export const trustTitle = (workspace: string): string => `Trust ${workspace}?`;
