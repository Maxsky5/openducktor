// The Agent defaults by role section of repository-model-defaults-fields.tsx: a card with its
// header and one row for each role. A row has the role label, Save in repository, Clear, and the
// model picker trigger that sums up the runtime, the model, the effort, and the speed of the role
// default. A role without a default uses the workspace default, so its two controls are off.
import { ChevronsUpDown } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import type { ModelChoice } from "../../sample/models";
import { flag } from "../flag";
import { ModelTrigger } from "../models/ModelTrigger";
import { Button } from "../ui/Button";
import { ROLE_LABELS } from "../vocabulary";
import { SharingControl } from "./SharedModels";
import "./RoleDefault.css";

/** The default of one role of the built-in workflow. */
export type RoleDefaultData = {
  role: "spec" | "planner" | "build" | "qa";
  /** The default of the role. Null shows Use workspace default. */
  value: ModelChoice | null;
};

/** One role row: flex-col gap-2 rounded-lg border border-border/80 bg-muted/20 p-3. */
export function RoleDefault({
  role,
  value,
  picker,
}: RoleDefaultData & {
  /** The open model picker under the trigger. */
  picker?: ReactNode;
}): ReactElement {
  return (
    <div className="rd-row" data-role={role}>
      <div className="rd-head">
        <p>{ROLE_LABELS[role]}</p>
        <span className="model-card-actions">
          <SharingControl status="local" data-disabled={flag(value === null)} />
          <Button
            variant="ghost"
            size="xs"
            className="model-card-clear"
            data-disabled={flag(value === null)}
          >
            Clear
          </Button>
        </span>
      </div>
      <div className="rd-field">
        {value ? (
          <ModelTrigger value={value} variant="form" />
        ) : (
          <span className="mt">
            Use workspace default
            <ChevronsUpDown className="mt-chevron" />
          </span>
        )}
        {picker}
      </div>
    </div>
  );
}

/** The section card, with the header of RepositoryRoleDefaultsHeader in settings. */
export function RoleDefaults({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="rd-section">
      <div className="rd-section-head">
        <div className="rd-section-title" data-section-title="">
          Agent defaults by role
        </div>
        <p>Override the workspace default for specific roles.</p>
      </div>
      <div className="rd-grid">{children}</div>
    </div>
  );
}
