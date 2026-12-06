type WorkflowStatusInput = {
  readonly builtin: boolean;
  readonly routeVersion: number | null;
  readonly hasDraft: boolean;
  readonly latestVersion: number | null;
};

export type StatusTone = "draft" | "published" | "locked";
export type StatusText = {
  readonly label: string;
  /** The label in a narrow header: `Draft` while a draft is open, or the version, such as `v2`. */
  readonly short: string;
  readonly tone: StatusTone;
};

/** The one status of a workflow: a draft, a published version, or a read-only view. */
export const workflowStatus = ({
  builtin,
  routeVersion,
  hasDraft,
  latestVersion,
}: WorkflowStatusInput): StatusText => {
  if (builtin) return { label: "Built-in", short: "Built-in", tone: "locked" };
  if (routeVersion !== null)
    return {
      label: `Version ${routeVersion} · Read-only`,
      short: `v${routeVersion}`,
      tone: "locked",
    };
  if (latestVersion === null) return { label: "Draft", short: "Draft", tone: "draft" };
  if (hasDraft)
    return {
      label: `Version ${latestVersion} · Unpublished changes`,
      short: "Draft",
      tone: "draft",
    };
  return {
    label: `Version ${latestVersion} · Published`,
    short: `v${latestVersion}`,
    tone: "published",
  };
};

/** The state of a workflow in its pill, and its version, such as "Version 2", or null. */
export type WorkflowListStatus = { readonly pill: StatusText; readonly version: string | null };

/** A pill of the Workflows list. The list has no narrow form, so the short label is the label. */
const listPill = (label: string, tone: StatusTone): StatusText => ({ label, short: label, tone });

/**
 * The status of a library workflow in the Workflows list. The pill names the state, as the version
 * switcher of the editor does, and the version shows under it, so the pill fits a narrow column.
 */
export const workflowListStatus = ({
  builtin,
  hasDraft,
  latestVersion,
}: Omit<WorkflowStatusInput, "routeVersion">): WorkflowListStatus => {
  if (builtin) return { pill: listPill("Read-only", "locked"), version: null };
  if (latestVersion === null) return { pill: listPill("Draft", "draft"), version: null };
  const version = `Version ${latestVersion}`;
  if (hasDraft) return { pill: listPill("Unpublished changes", "draft"), version };
  return { pill: listPill("Published", "published"), version };
};
