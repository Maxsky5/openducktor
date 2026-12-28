import type { ReactElement } from "react";

/** The line that replaces a settings section while its workflow roles load, or when the read fails. */
export function WorkflowSettingsStatus({ error }: { error: Error | null }): ReactElement {
  return <p role={error ? "alert" : "status"}>{error?.message ?? "Loading workflow roles..."}</p>;
}
