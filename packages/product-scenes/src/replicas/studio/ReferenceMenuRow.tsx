// The rows of the reference menu, the @ menu of the composer, from
// agent-chat-composer-reference-menu.tsx. A model shows the icon of its runtime, its name, the
// runtime and the profile, and the model id. A session of the task shows its role and the time
// since its last activity, and a file shows its name and its path. The section headers show only
// when sessions of the task lead the menu.
// composer-menu.ts filters the rows by `data-option`.
import type { ReactElement, ReactNode } from "react";
import { type ModelRef, modelKey, modelName, RUNTIME_LABELS } from "../../sample/models";
import { classes } from "../classes";
import { flag } from "../flag";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { RoleIcon } from "../ui/RoleIcon";
import { RuntimeIcon } from "../ui/RuntimeIcon";
import type { RoleId } from "../vocabulary";
import "./ComposerMenuRow.css";
import "./ReferenceMenuRow.css";

/** The name of the profile that each runtime has at first: modelProfileName. */
export const DEFAULT_PROFILE = "Default";

/** The text that a query of the menu searches: the id and the name of the model. */
function modelSearchText(target: ModelRef): string {
  return `${target.model} ${modelName(target)}`.toLowerCase();
}

export function ModelMenuRow({
  target,
  active = false,
}: {
  target: ModelRef;
  active?: boolean;
}): ReactElement {
  return (
    <span
      className="cm-row"
      data-active={flag(active)}
      data-option={modelSearchText(target)}
      data-model-option={modelKey(target)}
    >
      <span className="cm-row-icon">
        <RuntimeIcon kind={target.runtime} />
      </span>
      <span className="cm-row-text">
        <span className="rm-name">{modelName(target)}</span>
        <span className="rm-line">
          <span>{`${RUNTIME_LABELS[target.runtime]} · ${DEFAULT_PROFILE}`}</span>
          <code>{target.model}</code>
        </span>
      </span>
    </span>
  );
}

/** A session of another role of the task. An idle session has no second line. */
export function SessionMenuRow({
  role,
  title,
  activity,
  active = false,
}: {
  role: RoleId;
  title: string;
  activity: string;
  active?: boolean;
}): ReactElement {
  return (
    <span
      className="cm-row rm-session"
      data-active={flag(active)}
      data-option={title.toLowerCase()}
    >
      <span className="cm-row-icon rm-role">
        <RoleIcon role={role} />
      </span>
      <span className="cm-row-text">
        <span className="rm-line">
          <span className="rm-name">{title}</span>
          <span>{activity}</span>
        </span>
      </span>
    </span>
  );
}

/** A file of the checkout. */
export function FileMenuRow({
  path,
  active = false,
}: {
  path: string;
  active?: boolean;
}): ReactElement {
  return (
    <span className="cm-row" data-active={flag(active)} data-option={path.toLowerCase()}>
      <span className="cm-row-icon" data-tone="file">
        <FileTypeIcon path={path} />
      </span>
      <span className="cm-row-text">
        <span className="rm-name">{path.slice(path.lastIndexOf("/") + 1)}</span>
        <span className="cm-row-detail">{path}</span>
      </span>
    </span>
  );
}

/** The header of a section of the menu. A query hides it with the rows of its section. */
export function MenuSection({
  first = false,
  children,
}: {
  first?: boolean;
  children: ReactNode;
}): ReactElement {
  return <span className={classes("rm-section", !first && "rm-section-next")}>{children}</span>;
}
