// The Agents section of a repository in Settings with its sharing controls: the Default model and
// the Naming model cards of repository-model-block.tsx, the section under them, and the control of
// repository-control.tsx that saves a setting in the repository or shows where its value comes from.
// shared-settings.ts changes the status and the model of a card.
import { ChevronDown, ChevronsUpDown, FolderGit2, ShieldQuestionMark } from "lucide-react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import type { ModelChoice } from "../../sample/models";
import { flag } from "../flag";
import { ModelTrigger } from "../models/ModelTrigger";
import { Button } from "../ui/Button";
import {
  type ModelSetting,
  repositoryValueText,
  SHARED_MODEL_TEXT as TEXT,
  type SharedModelView,
  SHARING_LABELS,
  type SharingStatus,
} from "./sharing";
import "./RoleDefault.css";
import "./SharedModels.css";

type SharingControlProps = Omit<ComponentProps<typeof Button>, "children"> & {
  status: SharingStatus;
};

/** The quiet button of a setting: Save in repository, or the menu of a setting of the repository. */
export function SharingControl({ status, ...attributes }: SharingControlProps): ReactElement {
  return (
    <Button
      variant="ghost"
      size="xs"
      className="share-control"
      data-status={status}
      data-sharing-control=""
      {...attributes}
    >
      <FolderGit2 />
      <span data-sharing-label="">{SHARING_LABELS[status]}</span>
      <ShieldQuestionMark className="share-shield" />
      <ChevronDown className="share-chevron" />
    </Button>
  );
}

function ModelCard({
  setting,
  view,
  shared,
}: {
  setting: ModelSetting;
  view: SharedModelView;
  /** The value of the repository file. */
  shared: ModelChoice;
}): ReactElement {
  const { title, description } = TEXT[setting];
  return (
    <div className="model-card" data-shared-model={setting}>
      <div className="model-card-text">
        <div className="model-card-head">
          <strong>{title}</strong>
          <span className="model-card-actions">
            <SharingControl status={view.status} />
            <Button
              variant="ghost"
              size="xs"
              className="model-card-clear"
              data-disabled={flag(view.value === null)}
              data-model-clear=""
            >
              {TEXT.clear}
            </Button>
          </span>
        </div>
        <p>{description}</p>
      </div>
      <div className="model-card-field">
        <ModelTrigger value={view.value ?? shared} variant="form" hidden={view.value === null} />
        <span className="mt" hidden={view.value !== null} data-model-empty="">
          {TEXT.empty}
          <ChevronsUpDown className="mt-chevron" />
        </span>
      </div>
      <p className="model-card-hint" hidden={view.status !== "untrusted"} data-sharing-hint="">
        {repositoryValueText(shared)} <span>{TEXT.review}</span>
      </p>
    </div>
  );
}

type SharedModelsProps = {
  views: Record<ModelSetting, SharedModelView>;
  /** The values of the repository file. */
  shared: Record<ModelSetting, ModelChoice>;
  /** The Agent defaults by role section of RoleDefault.tsx. */
  children: ReactNode;
};

export function SharedModels({ views, shared, children }: SharedModelsProps): ReactElement {
  return (
    <div className="shared-models">
      <div className="model-cards">
        <ModelCard setting="defaultModel" view={views.defaultModel} shared={shared.defaultModel} />
        <ModelCard setting="namingModel" view={views.namingModel} shared={shared.namingModel} />
      </div>
      {children}
    </div>
  );
}
