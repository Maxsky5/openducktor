// The steps of the shared settings of a repository: a setting goes to the repository, and the
// visitor reviews and trusts a checkout. Each change shows at once, as in the app.
import { must } from "../../motion/dom";
import type { Scene } from "../../motion/scene";
import type { ModelChoice } from "../../sample/models";
import { modelTrigger } from "../models/model-trigger";
import { modal } from "../studio/modal";
import {
  type ModelSetting,
  modelSourceText,
  type SharedModelView,
  SHARING_LABELS,
  type SharingStatus,
  type TrustState,
} from "./sharing";

type SharedSettingsSteps = {
  /** Build time: the row of `setting` shows `view`. */
  show: (setting: ModelSetting, view: SharedModelView) => void;
  /** The repository control in the row of `setting`. */
  control: (setting: ModelSetting) => HTMLElement;
  /** The pointer rests on the control of `setting` from `at` until `until`. */
  hover: (setting: ModelSetting, at: number, until: number) => void;
  /** The setting gets `view` at `at`. */
  share: (setting: ModelSetting, view: SharedModelView, at: number) => void;
};

/** The models table of the Agents section in the window `root`. */
export function sharedSettings(scene: Scene, root: HTMLElement): SharedSettingsSteps {
  const row = (setting: ModelSetting): HTMLElement =>
    must(root, `[data-shared-model="${setting}"]`);
  const control = (setting: ModelSetting): HTMLElement =>
    must(row(setting), "[data-sharing-control]");

  const setStatus = (setting: ModelSetting, status: SharingStatus): void => {
    const button = control(setting);
    button.dataset.status = status;
    button.removeAttribute("data-hover");
    must(button, "[data-sharing-label]").textContent = SHARING_LABELS[status];
    must(row(setting), "[data-sharing-hint]").hidden = status !== "untrusted";
  };

  const setValue = (setting: ModelSetting, value: ModelChoice | null): void => {
    const trigger = must(row(setting), "[data-model-trigger]");
    trigger.hidden = value === null;
    must(row(setting), "[data-model-empty]").hidden = value !== null;
    must(row(setting), "[data-model-clear]").hidden = value === null;
    if (value) modelTrigger(trigger).set(value);
  };

  const show = (setting: ModelSetting, view: SharedModelView): void => {
    setStatus(setting, view.status);
    setValue(setting, view.value);
    must(row(setting), "[data-model-source]").textContent = modelSourceText(view);
  };

  return {
    show,
    control,
    hover: (setting, at, until) => {
      scene.at(at, () => control(setting).toggleAttribute("data-hover", true));
      scene.at(until, () => control(setting).removeAttribute("data-hover"));
    },
    share: (setting, view, at) => scene.at(at, () => show(setting, view)),
  };
}

type RepositoryTrustSteps = {
  /** Build time: the banner shows `state`, and the review is closed. */
  reset: (state: TrustState) => void;
  reviewButton: () => HTMLElement;
  openReview: (at: number) => void;
  confirmButton: () => HTMLElement;
  /** The host saves the trust from `at` to `end`. Then `apply` runs, and the review closes. */
  trust: (at: number, end: number, apply: () => void) => void;
};

/** The trust banner and the trust review in the window `root`. */
export function repositoryTrust(scene: Scene, root: HTMLElement): RepositoryTrustSteps {
  const overlay = must(root, "[data-trust-dialog]");
  const dialog = modal(scene, root, overlay);
  const confirm = must(overlay, "[data-trust-confirm]");
  const notice = (state: TrustState): HTMLElement =>
    must(root, `[data-trust-banner] [data-trust-notice="${state}"]`);
  const show = (state: TrustState): void => {
    notice("review").hidden = state !== "review";
    notice("trusted").hidden = state !== "trusted";
  };

  return {
    reset: (state) => {
      show(state);
      overlay.hidden = true;
    },
    reviewButton: () => must(notice("review"), "[data-trust-action]"),
    openReview: dialog.open,
    confirmButton: () => confirm,
    trust: (at, end, apply) => {
      scene.at(at, () => {
        confirm.toggleAttribute("data-busy", true);
        for (const button of [confirm, must(overlay, "[data-trust-cancel]")])
          button.toggleAttribute("data-disabled", true);
      });
      scene.at(end, () => {
        show("trusted");
        apply();
      });
      dialog.close(end);
    },
  };
}
