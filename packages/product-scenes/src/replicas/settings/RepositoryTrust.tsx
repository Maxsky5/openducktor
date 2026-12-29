// The trust of the shared files of a checkout: the line of repository-sharing-scope.tsx over the
// repository settings, and the review of trust-review-dialog.tsx. The line holds its two states,
// and shared-settings.ts shows one of them.
import {
  ChevronRight,
  FolderGit2,
  LoaderCircle,
  type LucideIcon,
  ShieldCheck,
  ShieldQuestionMark,
  TriangleAlert,
  X,
} from "lucide-react";
import type { ReactElement } from "react";
import type { ModelChoice } from "../../sample/models";
import { Button } from "../ui/Button";
import {
  type ModelSetting,
  modelValueText,
  SHARED_MODEL_TEXT,
  TRUST_DIALOG_TEXT as TEXT,
  TRUST_NOTICE_TEXT,
  type TrustState,
  trustTitle,
} from "./sharing";
import "../studio/StartDialog.css";
import "./RepositoryTrust.css";

const NOTICES = [
  { state: "review", Icon: ShieldQuestionMark },
  { state: "trusted", Icon: ShieldCheck },
] as const satisfies readonly { state: TrustState; Icon: LucideIcon }[];

export function TrustNotice({ state }: { state: TrustState }): ReactElement {
  return (
    <div className="trust-notice" data-trust-banner="">
      {NOTICES.map(({ state: notice, Icon }) => {
        const { title, action } = TRUST_NOTICE_TEXT[notice];
        return (
          <div
            className="trust-line"
            hidden={notice !== state}
            data-trust-notice={notice}
            key={notice}
          >
            <Icon />
            <span>{title}</span>
            <Button variant="outline" size="sm" data-trust-action="">
              {notice === "review" && <ShieldCheck />}
              {action}
            </Button>
          </div>
        );
      })}
    </div>
  );
}

type TrustDialogProps = {
  workspace: string;
  /** The path of the checkout. */
  path: string;
  /** The values of the repository file. */
  shared: Record<ModelSetting, ModelChoice>;
};

export function TrustDialog({ workspace, path, shared }: TrustDialogProps): ReactElement {
  return (
    <div className="st-overlay trust-overlay" hidden data-trust-dialog="">
      <div className="trust-box" data-dialog-box="">
        <div className="trust-head">
          <div className="trust-heading">
            <span className="trust-icon">
              <ShieldCheck />
            </span>
            <div>
              <b>{trustTitle(workspace)}</b>
              <p>{TEXT.description}</p>
            </div>
          </div>
          <div className="trust-path">
            <FolderGit2 />
            <code>{path}</code>
          </div>
        </div>
        <div className="trust-body">
          <div className="trust-card">
            <strong>{TEXT.settings}</strong>
            {(["defaultModel", "namingModel"] as const).map((setting) => (
              <div className="trust-row" key={setting}>
                <span>{SHARED_MODEL_TEXT[setting].title}</span>
                <span>{modelValueText(shared[setting])}</span>
              </div>
            ))}
          </div>
          <div className="trust-file">
            <ChevronRight />
            {TEXT.settingsFile}
          </div>
          <div className="trust-alert">
            <TriangleAlert />
            <p>{TEXT.warning}</p>
          </div>
        </div>
        <div className="trust-foot">
          <Button variant="outline" data-trust-cancel="">
            <X />
            {TEXT.cancel}
          </Button>
          <Button data-trust-confirm="">
            <ShieldCheck className="ui-idle-icon" />
            <LoaderCircle className="ui-busy-icon spin" />
            {TEXT.confirm}
          </Button>
        </div>
      </div>
    </div>
  );
}
