import {
  type AcceptedAgentUserMessage,
  type AgentSessionGoalCommand,
  AgentSessionMessageRefusedError,
} from "@openducktor/core";
import { z } from "zod";
import type { CodexAppServerClient, CodexSessionState } from "./types";
import { createCodexAcceptedUserMessage } from "./codex-app-server-streaming";
import { CodexMessageAcceptedError } from "./codex-message-accepted-error";
import { sendCodexUserMessage, type CodexTurnLifecycleContext } from "./codex-turn-lifecycle";
import { requireModelSelection, type CodexModels } from "./model-catalog";

export const codexGoalsEnabled = async (
  client: CodexAppServerClient,
  threadId: string,
): Promise<boolean> => {
  let cursor: string | null = null;
  do {
    const page = await client.experimentalFeatureList({ threadId, cursor });
    const goals = page.data.find((feature) => feature.name === "goals");
    if (goals) return goals.enabled;
    cursor = page.nextCursor;
  } while (cursor !== null);
  throw new Error(
    "Codex did not report the goal settings of this thread. Update Codex and reopen the session.",
  );
};

const jsonRpcErrorSchema = z.object({ message: z.string().min(1) });

/**
 * The reason that Codex gave for a refused request. A JSON-RPC error keeps the native error as
 * its cause, for example "goals feature is disabled".
 */
export const codexRefusalReason = (cause: unknown): string => {
  for (let current = cause; current instanceof Error; current = current.cause) {
    if (current.cause instanceof Error) continue;
    const nativeError = jsonRpcErrorSchema.safeParse(current.cause);
    if (nativeError.success) return nativeError.data.message;
  }
  return cause instanceof Error ? cause.message : String(cause);
};

export const startPersistentGoal = async ({
  client,
  session,
  models,
  objective,
  lifecycle,
  onAccepted,
}: {
  client: CodexAppServerClient;
  session: CodexSessionState;
  models: CodexModels;
  objective: string;
  lifecycle: CodexTurnLifecycleContext;
  onAccepted: () => void;
}): Promise<AcceptedAgentUserMessage> => {
  const selected = requireModelSelection(session.model);
  const model = { ...selected, variant: "persistent" };
  const { defaultReasoningEffort } = await models.validate(client, session.runtimeId, model);
  const parts = [{ kind: "text" as const, text: objective }];
  const message = createCodexAcceptedUserMessage({
    session,
    parts,
    model,
    resolvedQuestionRequestIds: [],
  });
  let accepted: AcceptedAgentUserMessage;
  let admissionError: CodexMessageAcceptedError | undefined;
  try {
    accepted = await sendCodexUserMessage(lifecycle, session.threadId, parts, message, "new_turn");
  } catch (cause) {
    if (!(cause instanceof CodexMessageAcceptedError)) throw cause;
    accepted = cause.acceptedMessage;
    admissionError = cause;
  }
  onAccepted();
  // turn/start also sets the thread default, even if an admitted turn ends immediately.
  const effort = selected.variant ?? defaultReasoningEffort;
  if (effort !== "persistent") {
    try {
      await client.threadSettingsUpdate({ threadId: session.threadId, effort });
    } catch (cause) {
      throw new CodexMessageAcceptedError(
        accepted,
        new Error(
          `Codex accepted the objective but could not restore the next turn's effort. Select it again. ${codexRefusalReason(cause)}`,
          { cause },
        ),
      );
    }
  }
  if (admissionError) throw admissionError;
  return accepted;
};

/**
 * Sends one goal action of the user to Codex. A new objective replaces the current goal and
 * starts it. Codex keeps the status of a goal when a request names no status, so set and resume
 * name `active`. `failureNote` adds the consequence of a refusal to its message.
 */
export const runCodexGoalCommand = async (
  client: CodexAppServerClient,
  threadId: string,
  command: AgentSessionGoalCommand,
  { onSent, failureNote = "" }: { onSent?: () => void; failureNote?: string } = {},
): Promise<void> => {
  let request: Promise<unknown>;
  if (command.kind === "clear") {
    request = client.threadGoalClear({ threadId, origin: "user" });
  } else {
    const params: Parameters<CodexAppServerClient["threadGoalSet"]>[0] = {
      threadId,
      origin: "user",
      status: command.kind === "pause" ? "paused" : "active",
    };
    if (command.kind === "set") params.objective = command.objective;
    request = client.threadGoalSet(params);
  }
  onSent?.();
  try {
    await request;
  } catch (cause) {
    const error = new Error(
      `Codex could not ${command.kind} the goal${failureNote}: ${codexRefusalReason(cause)}`,
      { cause },
    );
    // A refusal stays a refusal, so the caller can send the action again.
    throw cause instanceof AgentSessionMessageRefusedError
      ? new AgentSessionMessageRefusedError(error)
      : error;
  }
};

/**
 * An interrupt does not pause a Codex goal, and Codex starts a new goal turn when the thread goes
 * idle. Stop pauses the goal first.
 */
export const pauseCodexGoalForStop = (client: CodexAppServerClient, threadId: string) =>
  runCodexGoalCommand(
    client,
    threadId,
    { kind: "pause" },
    {
      failureNote: ", so the session did not stop",
    },
  );
