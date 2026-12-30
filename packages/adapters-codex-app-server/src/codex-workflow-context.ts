import { createHash, randomUUID } from "node:crypto";
import {
  type CodexAppServerTurnStartParams,
  type RuntimeSessionAssociation,
  isWorkflowDesignerSessionScope,
  MODEL_DELEGATION_GUIDANCE,
} from "@openducktor/contracts";

type TurnContext = NonNullable<CodexAppServerTurnStartParams["additionalContext"]>;

/** Native application context truncates each value at 4000 UTF-8 bytes. */
export const codexWorkflowContext = (prompt: string): TurnContext => {
  const revision = createHash("sha256").update(prompt).digest("hex");
  const parts: string[] = [];
  let part = "";
  let bytes = 0;
  for (const character of prompt) {
    const size = Buffer.byteLength(character, "utf8");
    if (bytes + size > 3000) {
      parts.push(part);
      part = "";
      bytes = 0;
    }
    part += character;
    bytes += size;
  }
  if (part) parts.push(part);
  return Object.fromEntries(
    parts.map((value, index) => [
      `openducktor-workflow-${revision}-${String(index).padStart(8, "0")}`,
      {
        kind: "application" as const,
        value: `Current OpenDucktor workflow context, revision ${revision}, part ${index + 1} of ${parts.length}. Together these parts replace all earlier OpenDucktor workflow context.\n${value}`,
      },
    ]),
  );
};

export const codexTurnContext = (
  scope: RuntimeSessionAssociation,
  prompt: string | undefined,
  continuation: boolean,
): TurnContext | undefined => {
  const context: TurnContext = prompt ? codexWorkflowContext(prompt) : {};
  // Codex defers MCP definitions. Ordinary chats lack a role prompt that names these tools.
  if (
    scope.kind === "repository" &&
    !scope.subagent &&
    !isWorkflowDesignerSessionScope(scope) &&
    !prompt?.includes(MODEL_DELEGATION_GUIDANCE)
  ) {
    context["openducktor-delegation"] = {
      kind: "application",
      value:
        "Resolve unknown model IDs once with odt_list_subagent_models. Delegate via odt_start_subagent.",
    };
  }
  // A continuation has no user input. Codex skips unchanged context, so each resume needs a new key.
  if (continuation) {
    context[`openducktor-resume-${randomUUID()}`] = {
      kind: "application",
      value:
        "Continue the work of the previous turn from where it stopped. Do not start over and do not wait for a new message.",
    };
  }
  return Object.keys(context).length ? context : undefined;
};
