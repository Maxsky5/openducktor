import type { WorkflowImportPreview } from "@openducktor/contracts";

export type ReadyPreview = Extract<WorkflowImportPreview, { outcome: "ready" }>;
export type Target = "new" | "update";
export type RoleChoice = "host" | "new";

/** The choice of each conflicting role of an import. A role without a choice keeps the host role. */
export const conflictChoices = (
  preview: ReadyPreview,
  choices: Readonly<Record<string, RoleChoice>>,
): Record<string, RoleChoice> =>
  Object.fromEntries(
    preview.roles
      .filter(({ status }) => status === "conflict")
      .map(({ id }) => [id, choices[id] ?? "host"]),
  );
