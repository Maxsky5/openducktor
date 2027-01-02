import { describe, expect, test } from "bun:test";
import {
  MODEL_TABLE_TEXT,
  type ModelSetting,
  repositoryValueText,
  SHARING_LABELS,
  TRUST_DIALOG_TEXT,
  TRUST_NOTICE_TEXT,
  trustTitle,
} from "./replicas/settings/sharing";
import type { ModelChoice } from "./sample/models";
import { FILE_LINES, FILE_NAME, SHARED, VIEWS } from "./scenes/team-share/sample";
import { importProduct, readProductWords } from "./test-support/product-source";

const COMPONENTS = "packages/frontend/src/components/features";
const MODELS = "packages/frontend-core/src/models";
const SHARING = `${COMPONENTS}/settings/repository-sharing`;

/** A model of the settings file. */
type FileModel = { runtimeKind: string; providerId: string; modelId: string; variant?: string };
type SettingsFile = { version: number } & Record<ModelSetting, FileModel>;

// SAFETY: shared-repo-settings-text.ts exports these functions, and a missing export fails the test.
const fileText = await importProduct<{
  parseSharedSettingsText: (text: string) => { ok: boolean; values?: SettingsFile };
  formatSharedSettingsFile: (file: SettingsFile) => string;
}>("packages/contracts/src/shared-repo-settings-text.ts");
// SAFETY: shared-repo-settings-schemas.ts exports the path of the file.
const { SHARED_SETTINGS_FILE_PATH } = await importProduct<{ SHARED_SETTINGS_FILE_PATH: string }>(
  "packages/contracts/src/shared-repo-settings-schemas.ts",
);
// SAFETY: shared-setting-text.ts exports these functions, and a missing export fails the test.
const settingText = await importProduct<{
  sharedSettingLabel: (target: { name: ModelSetting }, names: Record<string, never>) => string;
}>(`${SHARING}/shared-setting-text.ts`);
type SharingSource = {
  workspaceId: string;
  review: { trust: "trusted" | "untrusted"; blocked: null };
  file: SettingsFile | null;
};
// SAFETY: repository-sharing-model.ts exports this function, and a missing export fails the test.
const { sharingStatusOf } = await importProduct<{
  sharingStatusOf: (
    source: SharingSource,
    local: Record<string, never>,
    target: { name: ModelSetting },
  ) => string;
}>(`${SHARING}/repository-sharing-model.ts`);
const words = await readProductWords([
  `${SHARING}/repository-sharing-scope.tsx`,
  `${SHARING}/sharing-control.tsx`,
  `${SHARING}/trust-review-dialog.tsx`,
  `${COMPONENTS}/repository/repository-control.tsx`,
  `${COMPONENTS}/repository/model-defaults/model-defaults-table.tsx`,
  `${COMPONENTS}/settings/settings-repository-agents-section.tsx`,
  `${MODELS}/model-defaults.ts`,
  `${MODELS}/model-page-text.ts`,
  `${MODELS}/use-model-slot.ts`,
]);

/** A model of the file as the sample catalogs name it. */
const choiceOf = ({ runtimeKind, modelId, variant = "" }: FileModel): ModelChoice => ({
  // SAFETY: the next expect compares the choice with a model of the sample catalogs.
  runtime: runtimeKind as ModelChoice["runtime"],
  model: modelId,
  effort: variant,
});

describe("the shared settings copied from the app", () => {
  test("the file of the scene is the file that the app writes for the two models", () => {
    expect(FILE_NAME).toBe(SHARED_SETTINGS_FILE_PATH);
    const text = `${FILE_LINES.join("\n")}\n`;
    const parsed = fileText.parseSharedSettingsText(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.values) throw new Error("The settings file of the scene is not valid.");
    expect(fileText.formatSharedSettingsFile(parsed.values)).toBe(text);
    for (const setting of ["defaultModel", "namingModel"] as const)
      expect(choiceOf(parsed.values[setting])).toEqual(SHARED[setting]);
    expect(VIEWS.mayaAfter).toEqual(VIEWS.samAfter);
  });

  test("the controls and the table have the words of the app", () => {
    for (const label of Object.values(SHARING_LABELS)) expect(words).toContain(`label: "${label}"`);
    const { defaultModel, namingModel, source, title, review, ...text } = MODEL_TABLE_TEXT;
    for (const row of [defaultModel, namingModel]) expect(words).toContain(`return "${row.title}"`);
    expect(words).toContain(`NAMING_MODEL_DETAIL = "${namingModel.detail}"`);
    expect(words).toContain(`title="${title}"`);
    expect(words).toContain(review);
    for (const copy of [...Object.values(text), ...Object.values(source)])
      expect(words).toContain(`"${copy}"`);
    expect(repositoryValueText(SHARED.defaultModel)).toEndWith(". Trust the repository to use it.");
    expect(words).toContain("Repository value: {value}. Trust the repository to use it.");
    for (const name of ["defaultModel", "namingModel"] as const)
      expect(settingText.sharedSettingLabel({ name }, {})).toBe(MODEL_TABLE_TEXT[name].title);
  });

  test("each control has the status that the app gives it at that step", () => {
    const { values: file = null } = fileText.parseSharedSettingsText(FILE_LINES.join("\n"));
    const steps = [
      // Sam trusted the checkout before, so a saved setting is in use at once.
      { view: VIEWS.samBefore, trust: "trusted", file: null },
      { view: VIEWS.samAfter, trust: "trusted", file },
      { view: VIEWS.mayaBefore, trust: "untrusted", file },
      { view: VIEWS.mayaAfter, trust: "trusted", file },
    ] as const;
    for (const { view, trust, file: shared } of steps)
      for (const name of ["defaultModel", "namingModel"] as const) {
        const source = {
          workspaceId: "fieldnotes",
          review: { trust, blocked: null },
          file: shared,
        };
        expect(sharingStatusOf(source, {}, { name })).toBe(view[name].status);
      }
  });

  test("the banner and the review have the words of the app", () => {
    for (const notice of Object.values(TRUST_NOTICE_TEXT))
      for (const text of Object.values(notice)) expect(words).toContain(text);
    for (const text of Object.values(TRUST_DIALOG_TEXT)) expect(words).toContain(text);
    expect(words).toContain(trustTitle("${workspaceName}"));
  });
});
