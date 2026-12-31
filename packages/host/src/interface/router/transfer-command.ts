import {
  type AgentChatRef,
  type HostCommandInputRecord,
  type HostCommandName,
  RUNNER_COMMAND_INPUT_SCHEMAS,
  agentChatHandoffSendSchema,
  gitChatOwnerSchema,
  isHostReadCommand,
  runnerIdSchema,
  sideChatStartSchema,
  workflowLaunchRequestSchema,
  workspaceSessionLaunchRequestSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import type { HeldLaunch, TransferIntent } from "../../application/transfers/transfer-intent";
import { HostValidationError } from "../../effect/host-errors";
import { decodeCommandInput } from "../commands/command-inputs";
import { resourceScope } from "../runner-link/server/resource-scope";

const text = z.string().min(1);
const related = (chat: AgentChatRef) => (chat.kind === "task_session" ? [chat.first] : []);

function launchInput(command: HostCommandName, args: HostCommandInputRecord) {
  const read = <S extends z.ZodType<object>>(
    schema: S,
    project: (input: z.output<S>) => HeldLaunch,
  ) =>
    Effect.suspend(() => decodeCommandInput(schema, args, command)).pipe(
      Effect.map((input) => ({
        ...project(input),
        apply: () => Object.assign(args, input),
      })),
    );
  switch (command) {
    case "agent_session_workflow_launch":
      return read(workflowLaunchRequestSchema, (input) => {
        const { decision } = input.policy;
        return {
          runner: input,
          session: decision.startMode === "fresh" ? undefined : decision.sourceSession,
          directory: decision.startMode === "fresh" ? decision : undefined,
          model: decision.startMode === "reuse" ? undefined : decision.selectedModel,
          parts: input.instruction.kind === "message" ? input.instruction.parts : undefined,
        };
      });
    case "workspace_session_launch":
      return read(workspaceSessionLaunchRequestSchema, (input) => ({
        runner: input,
        session: input,
        directory: input.location === "existing_worktree" ? input.existingWorktree : undefined,
        model: input.selectedModel,
        parts: input.parts,
      }));
    case "agent_chat_handoff_send":
      return read(agentChatHandoffSendSchema, (input) => ({
        related: [input.expectedActive, ...related(input.chat)],
        model: input.destination,
        parts: input.parts,
      }));
    case "side_chat_start":
      return read(sideChatStartSchema, (input) => ({
        related: [input.expectedActive, ...related(input.parent)],
        parts: input.question?.parts,
      }));
    case "workspace_session_start":
    case "workspace_session_fork":
      return Effect.succeed({});
    case "agent_session_goal_control":
      if (args.action !== "resume") return;
      return read(RUNNER_COMMAND_INPUT_SCHEMAS[command], (input) => ({
        runner: input,
        session: input,
      }));
    case "agent_session_workflow_fork":
    case "agent_session_workflow_start":
    case "agent_session_control_fork":
    case "agent_session_control_resume":
    case "agent_session_control_start":
    case "agent_session_message_submit":
      return read(RUNNER_COMMAND_INPUT_SCHEMAS[command], (input) => ({
        runner: input,
        session: input,
        model: "model" in input ? input.model : undefined,
        parts: "parts" in input ? input.parts : undefined,
      }));
  }
}

export function transferIntent(
  command: HostCommandName,
  args: HostCommandInputRecord,
): Effect.Effect<TransferIntent | undefined, HostValidationError> {
  if (command.startsWith("runner_transfer") || isHostReadCommand(command))
    return Effect.succeed(undefined);
  if (/^(git_|filesystem_|workspace_file|terminal_create)/.test(command)) {
    const scope = resourceScope(args);
    const path =
      text.safeParse(args.workingDir ?? args.rootPath ?? args.worktreePath ?? args.workingDirectory)
        .data ?? null;
    if (!command.startsWith("git_") || args.gitChatOwner === undefined)
      return Effect.succeed({ kind: "write", scope, path });
    const owner = gitChatOwnerSchema.safeParse(args.gitChatOwner).data;
    const runnerId = runnerIdSchema.safeParse(args.runnerId).data;
    if (!owner || !runnerId || owner.workspaceId !== args.workspaceId)
      return Effect.fail(
        new HostValidationError({
          message: "Select the workspace of this chat before changing Git state.",
        }),
      );
    delete args.gitChatOwner;
    return Effect.succeed({
      kind: "write",
      scope: { ...scope, sessionId: owner.sessionId },
      path,
      chat: { ...owner, runnerId },
    });
  }
  if (command === "task_apply_event" || command === "workspace_session_archive")
    return Effect.succeed({ kind: "block", scope: resourceScope(args) });
  const read = launchInput(command, args);
  if (!read) return Effect.succeed(undefined);
  return Effect.succeed({
    kind: command === "agent_session_message_submit" ? "message" : "launch",
    scope: {
      ...resourceScope(args),
      externalSessionId: text.safeParse(args.externalSessionId).data,
      workingDirectory: text.safeParse(args.workingDirectory).data,
    },
    label: command,
    workflow: command === "agent_session_workflow_launch",
    read,
  });
}
