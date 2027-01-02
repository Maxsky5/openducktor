// The models table of the Agents section of a repository in Settings, from model-defaults-table.tsx
// and settings-repository-agents-section.tsx, in a table narrower than 44rem. A row has the name of
// the default, the control of repository-control.tsx that saves it in the repository, Clear, the
// model picker trigger, and the level that gives the model. shared-settings.ts changes the status
// and the model of a row.
import { ChevronDown, ChevronsUpDown, FolderGit2, ShieldQuestionMark } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import type { ModelChoice } from "../../sample/models";
import { ModelTrigger } from "../models/ModelTrigger";
import { Button } from "../ui/Button";
import { ROLE_LABELS } from "../vocabulary";
import {
  MODEL_TABLE_TEXT as TEXT,
  type ModelSetting,
  modelSourceText,
  repositoryValueText,
  SHARING_LABELS,
  type SharedModelView,
  type SharingStatus,
} from "./sharing";
import "./ModelDefaults.css";

/** The default of one role of the built-in workflow. */
export type RoleDefaultData = {
  role: "spec" | "planner" | "build" | "qa";
  value: ModelChoice;
};

/** The table card: overflow-hidden rounded-xl border border-border bg-card. */
export function ModelDefaults({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="md-table">
      <div className="md-table-title" data-section-title="">
        {TEXT.title}
      </div>
      {children}
    </div>
  );
}

function RowText({ label, detail }: { label: string; detail?: string | undefined }): ReactElement {
  return (
    <div className="md-label">
      <p>{label}</p>
      {detail && <small>{detail}</small>}
    </div>
  );
}

function RowActions({
  status,
  clears,
}: {
  status: SharingStatus;
  /** The repository has its own value, so the row has Clear. */
  clears: boolean;
}): ReactElement {
  return (
    <span className="md-actions">
      <Button
        variant="ghost"
        size="xs"
        className="share-control"
        data-status={status}
        data-sharing-control=""
      >
        <FolderGit2 />
        <span data-sharing-label="">{SHARING_LABELS[status]}</span>
        <ShieldQuestionMark className="share-shield" />
        <ChevronDown className="share-chevron" />
      </Button>
      <span hidden={!clears} data-model-clear="">
        <Button variant="ghost" size="xs" className="md-clear">
          {TEXT.clear}
        </Button>
      </span>
    </span>
  );
}

/** The row of one role that has its own model. */
export function RoleDefault({
  role,
  value,
  picker,
}: RoleDefaultData & {
  /** The open model picker under the trigger. */
  picker?: ReactNode;
}): ReactElement {
  return (
    <div className="md-row" data-role={role}>
      <RowText label={ROLE_LABELS[role]} />
      <RowActions status="local" clears />
      <div className="md-field">
        <ModelTrigger value={value} variant="form" />
        {picker}
      </div>
      <p className="md-source">{modelSourceText({ status: "local", value })}</p>
    </div>
  );
}

/** The row of a model that the scenes save in the repository. */
export function SharedModel({
  setting,
  view,
  shared,
}: {
  setting: ModelSetting;
  view: SharedModelView;
  /** The value of the repository file. */
  shared: ModelChoice;
}): ReactElement {
  const { title, detail } = TEXT[setting];
  return (
    <div className="md-row" data-shared-model={setting}>
      <RowText label={title} detail={detail} />
      <RowActions status={view.status} clears={view.value !== null} />
      <div className="md-field">
        <ModelTrigger value={view.value ?? shared} variant="form" hidden={view.value === null} />
        <span className="mt" hidden={view.value !== null} data-model-empty="">
          {TEXT.off}
          <ChevronsUpDown className="mt-chevron" />
        </span>
      </div>
      <p className="md-source" data-model-source="">
        {modelSourceText(view)}
      </p>
      <p className="md-hint" hidden={view.status !== "untrusted"} data-sharing-hint="">
        {repositoryValueText(shared)} <span>{TEXT.review}</span>
      </p>
    </div>
  );
}
