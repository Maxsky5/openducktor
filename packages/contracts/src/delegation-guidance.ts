import type { RuntimeSessionAssociation } from "./agent-session-schemas";
import { isWorkflowDesignerSessionScope } from "./workspace-session-builtin-roles";
import { modelMentions } from "./model-mention";
import type {
  SubagentModelPage,
  SubagentModelSearch,
  SubagentStartReply,
} from "./odt-subagent-tool-schemas";
import type { SendSessionMessageResult } from "./odt-session-tool-schemas";

export const MODEL_DELEGATION_GUIDANCE = [
  "Use odt_start_subagent once per requested model. No substitutes, native agents or CLI.",
  "A mention with efforts is resolved. Skip lookup. Only for missing IDs or efforts use odt_list_subagent_models once by name.",
  "Choose ONE effort per model ([] means null). If the requested effort isn't listed, report it as unavailable without launching.",
  "Launch independent tasks in parallel. Split edits by file. Follow next. Never poll.",
].join(" ");

export function repositoryDelegationGuidance(text: string) {
  return modelMentions(text).length ? MODEL_DELEGATION_GUIDANCE : undefined;
}

/** The user names a Routine. The word is the same in most languages with a Latin script. */
const ROUTINE_WORD = /\broutines?\b/i;

/**
 * Names the tools that a runtime hides until the model searches for them. Without it, a model
 * looks for a Routine or a subagent in the code.
 */
export function deferredToolReminder(
  scope: RuntimeSessionAssociation,
  message: string,
): string | undefined {
  if (scope.kind !== "repository" || scope.subagent || isWorkflowDesignerSessionScope(scope))
    return;
  const reminders = [
    ...(repositoryDelegationGuidance(message)
      ? []
      : [
          "Resolve unknown model IDs once with odt_list_subagent_models. Delegate via odt_start_subagent unless a native agent is requested.",
        ]),
    ...(ROUTINE_WORD.test(message)
      ? [
          "OpenDucktor stores Routines. Use odt_list_routines, odt_create_routine, odt_update_routine and odt_delete_routine.",
        ]
      : []),
  ];
  return reminders.length > 0 ? reminders.join(" ") : undefined;
}

export const SUBAGENT_RUNNING_NEXT =
  "Result arrives automatically. Do not poll or resend. Continue other work or end your turn.";
export const SUBAGENT_TIMEOUT_NEXT = "The wait expired. Still running. " + SUBAGENT_RUNNING_NEXT;
export const SUBAGENT_INSPECT_NEXT =
  "Use odt_get_subagent with this subagentId and runId for details.";

export function followUpGuidance(delivery: SendSessionMessageResult["delivery"]) {
  return delivery === "uncertain" ? undefined : SUBAGENT_RUNNING_NEXT;
}

export function modelSearchGuidance(
  { query, cursor }: SubagentModelSearch,
  page: SubagentModelPage,
) {
  if (!query || cursor || page.problem || page.remaining || page.nextCursor) return;
  const term = query.toLowerCase();
  const exact = page.models.filter(
    (model) => model.modelId.toLowerCase() === term || model.modelName.toLowerCase() === term,
  );
  if (page.models.length && exact.length !== 1) return;
  return exact.length
    ? "Use the exact match with odt_start_subagent. Choose one effort or null for []. Skip further searches."
    : "No match in this scope. Report the model as unavailable. Do not retry or launch.";
}
export function launchGuidance(input: SubagentStartReply): string | undefined {
  if (input.returned === "started") return SUBAGENT_RUNNING_NEXT;
  if (input.returned === "completed") return;
  const { run } = input;
  if (
    input.returned === "uncertain" ||
    run.status === "unconfirmed" ||
    run.status === "delivery_unknown"
  )
    return "Report the uncertain status to the user. Do not repeat the launch.";
  if (run.pendingInput.length) {
    const canAnswer = run.pendingInput.some((item) => item.parentCanAnswer);
    return canAnswer
      ? run.questions.length
        ? "Use odt_answer_subagent_question if the instructions give the answer. Otherwise let the user decide."
        : SUBAGENT_INSPECT_NEXT
      : "Let the user handle the pending request. Do not poll.";
  }
  if (run.status === "succeeded" || run.status === "failed" || run.status === "cancelled") return;
  return input.returned === "timeout" ? SUBAGENT_TIMEOUT_NEXT : SUBAGENT_RUNNING_NEXT;
}
