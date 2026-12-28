import type { AgentAssetField, AgentAssetIssue, RuntimeKind } from "@openducktor/contracts";
import type { SectionProps } from "./agent-asset-form-sections";
import { runtimeLabel } from "./agent-asset-labels";

/** A page of the form: the common fields, the instructions, or the options of one runtime. */
export type FormPage = "general" | "instructions" | RuntimeKind;

const INSTRUCTION_FIELDS: readonly AgentAssetField[] = ["instructions"];
const RUNTIME_FIELDS: readonly AgentAssetField[] = ["nativeText", "model"];

/** The pages of the form, in the order of the sidebar. */
export const formPages = (form: SectionProps["form"]) => {
  const runtimes = form.meta.sections.flatMap((section) =>
    section.runtimes.map((runtimeKind) => ({ runtimeKind, section })),
  );
  return { hasInstructions: form.state.kind !== "mcp_server", runtimes };
};

/** The name of a page in the sidebar. */
export const pageLabel = (page: FormPage): string => {
  if (page === "general") return "General";
  if (page === "instructions") return "Instructions";
  return runtimeLabel(page);
};

/** The page that shows an issue. */
export const pageOfIssue = (issue: AgentAssetIssue, runtimes: readonly RuntimeKind[]): FormPage => {
  if (issue.field === "instructions") return "instructions";
  if (RUNTIME_FIELDS.includes(issue.field)) return issue.runtimeKind ?? runtimes[0] ?? "general";
  return "general";
};

/**
 * True when an issue of the form belongs to the page. A runtime page also shows the issues of the
 * native text of a file that it shares with other runtimes.
 */
export const pageHasIssues = (form: SectionProps["form"], page: FormPage): boolean => {
  const issues = form.meta.issues;
  if (page === "general") {
    return issues.some(
      (issue) => !INSTRUCTION_FIELDS.includes(issue.field) && !RUNTIME_FIELDS.includes(issue.field),
    );
  }
  if (page === "instructions") return issues.some((issue) => issue.field === "instructions");
  const sharing = new Set(
    form.meta.sections.find((section) => section.runtimes.includes(page))?.runtimes,
  );
  return issues.some(
    (issue) =>
      RUNTIME_FIELDS.includes(issue.field) &&
      (issue.runtimeKind === null ||
        issue.runtimeKind === page ||
        (issue.field === "nativeText" && sharing.has(issue.runtimeKind))),
  );
};
