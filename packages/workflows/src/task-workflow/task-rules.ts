import type { TaskArtifactSummary } from "@openducktor/contracts";
import type { TaskWorkflow, TaskWorkflowArtifact } from "./task-workflow";

type ArtifactVerdict = Extract<TaskWorkflowArtifact, { kind: "review" }>["verdicts"][number];

/** Why an agent event is refused. Each caller writes its own message. */
export type AgentEventDenial =
  | { readonly kind: "not_agent_event" }
  | {
      readonly kind: "role_cannot_send";
      readonly roleId: string;
      /** The roles that may send the event. */
      readonly roles: readonly string[];
    }
  | { readonly kind: "note_required" };

/**
 * Why the workflow refuses an agent event, or undefined when it accepts it. A role of undefined is
 * a person, who may send every agent event.
 */
export const agentEventDenial = (
  workflow: TaskWorkflow,
  eventId: string,
  roleId: string | undefined,
  note: string | undefined,
): AgentEventDenial | undefined => {
  const event = workflow.agentEvent(eventId);
  if (!event) return { kind: "not_agent_event" };
  if (roleId !== undefined && !event.roles.includes(roleId))
    return { kind: "role_cannot_send", roleId, roles: event.roles };
  if (event.note === "required" && note === undefined) return { kind: "note_required" };
  return undefined;
};

/** Whether a session of the role may save the artifact. */
export const roleWritesArtifact = (workflow: TaskWorkflow, roleId: string, code: string) =>
  workflow.hasRole(roleId) && workflow.role(roleId).writes.includes(code);

/**
 * The declared verdict of a save, or why the save has a wrong verdict. A document takes no
 * verdict. A review takes one declared verdict, and only a submit can save it.
 */
export const checkArtifactVerdict = (
  artifact: TaskWorkflowArtifact,
  verdict: string | undefined,
  submit: boolean,
):
  | { readonly kind: "valid"; readonly verdict: ArtifactVerdict | undefined }
  | { readonly kind: "document_has_no_verdicts" }
  | { readonly kind: "review_needs_one_verdict"; readonly verdicts: readonly string[] } => {
  if (artifact.kind !== "review")
    return verdict === undefined
      ? { kind: "valid", verdict: undefined }
      : { kind: "document_has_no_verdicts" };
  const declared = artifact.verdicts.find((candidate) => candidate.id === verdict);
  return declared && submit
    ? { kind: "valid", verdict: declared }
    : { kind: "review_needs_one_verdict", verdicts: artifact.verdicts.map(({ id }) => id) };
};

/**
 * The artifacts that a `worktree.reset` effect clears: every review artifact. `present` lists the
 * cleared artifacts that the summary holds. The effect also clears the pull request link.
 */
export const worktreeResetArtifacts = (
  workflow: TaskWorkflow,
  artifactSummary: TaskArtifactSummary,
) => ({
  codes: workflow.reviewArtifactCodes,
  present: workflow.reviewArtifactCodes.filter((code) => artifactSummary[code]?.present),
});
