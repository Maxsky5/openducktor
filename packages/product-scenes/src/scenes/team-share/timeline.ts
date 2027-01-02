import { must } from "../../motion/dom";
import type { SceneBuilder } from "../../motion/scene";
import { settingsDialog } from "../../replicas/settings/settings-dialog";
import { repositoryTrust, sharedSettings } from "../../replicas/settings/shared-settings";
import { pointer } from "../../replicas/shell/cursor";
import { handover } from "./handover";
import { VIEWS } from "./sample";

/** Seconds of the save of the settings, and of the trust. */
const SAVING = 0.5;
const TRUSTING = 0.55;

/** Seconds that the visitor reads the text of the file. */
const READ_FILE = 1.5;

/** Seconds that Maya reads the banner, then the review. */
const READ_NOTICE = 0.9;
const READ_REVIEW = 1.3;

/** Seconds that the last frame stays before the loop ends. */
const HOLD = 3;

/**
 * Sam shares two settings of the repository with Maya. Sam selects Save in repository on the
 * default model and on the naming model, and their source changes to Shared file at once. Save
 * settings writes .openducktor.json and closes Settings. The new file shows, git push takes it to
 * the remote branch, and git pull takes a copy to the checkout of Maya. Maya opens Settings, which
 * asks for a review, reads the values, and trusts the repository. The banner turns to Trusted
 * repository, and the two settings take the values of the file. The markup holds the last frame.
 */
export const build: SceneBuilder = (scene) => {
  const root = must(scene.stage, "[data-root]");
  const samWindow = must(root, '[data-checkout="sam"]');
  const mayaWindow = must(root, '[data-checkout="maya"]');
  const samSettings = settingsDialog(scene, samWindow);
  const mayaSettings = settingsDialog(scene, mayaWindow);
  const samModels = sharedSettings(scene, samWindow);
  const mayaModels = sharedSettings(scene, mayaWindow);
  const trust = repositoryTrust(scene, mayaWindow);
  const file = handover(scene, root);
  const cursor = pointer(scene, root);
  const settings = ["defaultModel", "namingModel"] as const;

  // Start: Sam has the Agents section open with two local values. Maya is on the Kanban board.
  file.reset();
  must(samWindow, "[data-settings-dialog]").hidden = false;
  mayaSettings.reset("Repositories");
  trust.reset("review");
  for (const setting of settings) {
    samModels.show(setting, VIEWS.samBefore[setting]);
    mayaModels.show(setting, VIEWS.mayaBefore[setting]);
  }

  // 1. Sam saves the two settings in the repository. Each row changes at once.
  const first = cursor.click(() => samModels.control("defaultModel"), 0.5, 0.8);
  samModels.hover("defaultModel", first - 0.12, first + 0.3);
  samModels.share("defaultModel", VIEWS.samAfter.defaultModel, first + 0.05);
  scene.mark("share", first);
  const second = cursor.click(() => samModels.control("namingModel"), first + 0.6, 0.5);
  samModels.hover("namingModel", second - 0.12, second + 0.3);
  samModels.share("namingModel", VIEWS.samAfter.namingModel, second + 0.05);

  // 2. Save settings writes the file and closes Settings. The new file shows over the window.
  const saved = cursor.click(samSettings.saveButton, second + 0.65, 0.65);
  const written = saved + SAVING;
  samSettings.saveAndClose(saved + 0.05, written);
  cursor.hide(written);
  const shown = file.rise(written + 0.05);
  scene.mark("file", shown);

  // 3. The file folds and goes over the line of Git: to the remote branch, then to Maya.
  const folded = file.fold(shown + READ_FILE);
  const pushed = file.push(folded + 0.05);
  scene.mark("pushed", pushed);
  const landed = file.pull(pushed + 0.25);
  scene.mark("pulled", landed);

  // 4. Maya opens Settings on the Agents section, and the banner asks for a review.
  const opened = cursor.click(() => must(mayaWindow, "[data-settings-button]"), landed + 0.2, 0.75);
  mayaSettings.open(opened + 0.05);
  scene.mark("notice", opened);

  // 5. Maya reads the values in the review and trusts the repository. The values apply at once.
  const reviewed = cursor.click(trust.reviewButton, opened + READ_NOTICE, 0.8);
  trust.openReview(reviewed + 0.05);
  scene.mark("review", reviewed);
  const confirmed = cursor.click(trust.confirmButton, reviewed + READ_REVIEW, 0.65);
  const trusted = confirmed + TRUSTING;
  trust.trust(confirmed + 0.05, trusted, () => {
    for (const setting of settings) mayaModels.show(setting, VIEWS.mayaAfter[setting]);
  });
  scene.mark("trusted", trusted);
  cursor.hide(trusted + 0.5);
  scene.endAt(trusted + HOLD);
};
