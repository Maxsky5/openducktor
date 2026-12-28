import type { z } from "zod";
import type { HostCommandInputRecord, HostCommandName } from "./host-command-contracts";
import { RUNNER_COMMAND_INPUT_SCHEMAS } from "./runner-command-input-schemas";

/**
 * The client commands that name a runner. Each one has its contract input in
 * `RUNNER_COMMAND_INPUT_SCHEMAS`, which requires a top-level `runnerId`. The other commands do not
 * accept a top-level `runnerId`.
 */
export type RunnerCommandName = keyof typeof RUNNER_COMMAND_INPUT_SCHEMAS;
export const isRunnerCommand = (command: string): command is RunnerCommandName =>
  Object.hasOwn(RUNNER_COMMAND_INPUT_SCHEMAS, command);

// SAFETY: the keys of `RUNNER_COMMAND_INPUT_SCHEMAS` are exactly the runner command names.
const commandNames = Object.keys(RUNNER_COMMAND_INPUT_SCHEMAS) as RunnerCommandName[];
export const RUNNER_COMMAND_NAMES: readonly RunnerCommandName[] = commandNames;

/**
 * The runner commands that the server runs. The server reads the state of the runner for them
 * through runner operations. The server relays each other runner command to the runner that the
 * command names, and the runner runs it.
 */
export const SERVER_RUN_RUNNER_COMMANDS = [
  "agent_runtime_file_status",
  "agent_runtime_load_catalog",
  "agent_runtime_load_session_diff",
  "agent_runtime_load_session_history",
  "agent_runtime_load_session_history_page",
  "agent_runtime_load_session_mcp_servers",
  "agent_runtime_load_session_todos",
  "agent_runtime_load_session_tool_part",
  "agent_runtime_search_files",
  "agent_session_background_task_stop",
  "agent_session_control_fork",
  "agent_session_control_release",
  "agent_session_control_resume",
  "agent_session_control_start",
  "agent_session_control_stop",
  "agent_session_control_update_model",
  "agent_session_goal_control",
  "agent_session_live_allow_denied_action",
  "agent_session_live_attach",
  "agent_session_live_load_context",
  "agent_session_live_load_diff",
  "agent_session_live_reply_question",
  "agent_session_message_queue_manage",
  "agent_session_message_submit",
  "agent_session_stop",
  "agent_session_workflow_fork",
  "agent_session_workflow_start",
  "subagent_result_resend",
  "subagent_stop",
  "agent_session_workflow_launch",
  "workspace_session_worktrees_list",
  "workspace_session_external_list",
  "workspace_session_external_release",
  "workspace_session_import",
  "workspace_session_launch",
  "workspace_checkout_attach",
  "workspace_get_shared_repo_settings",
  "workspace_save_shared_repo_settings",
  "workspace_set_shared_repo_settings_trust",
  "workspace_stage_local_attachment",
  "workflow_repository_remove",
  "workflow_repository_save",
  "workspace_provider_setup_begin",
  "workspace_resolve_path",
] as const satisfies readonly RunnerCommandName[];
/** A runner command that the server runs. */
export type ServerRunRunnerCommandName = (typeof SERVER_RUN_RUNNER_COMMANDS)[number];
/** A runner command that the server relays to the runner, which runs it. */
export type RelayedRunnerCommandName = Exclude<RunnerCommandName, ServerRunRunnerCommandName>;

const serverRunCommands = new Set<string>(SERVER_RUN_RUNNER_COMMANDS);
const isRelayedRunnerCommand = (command: RunnerCommandName): command is RelayedRunnerCommandName =>
  !serverRunCommands.has(command);
/** The runner commands that the server relays to the runner: each other runner command. */
export const RELAYED_RUNNER_COMMANDS: readonly RelayedRunnerCommandName[] =
  RUNNER_COMMAND_NAMES.filter(isRelayedRunnerCommand);

/**
 * The args of a host command. A runner command takes the input of its contract schema. Another
 * command takes a record without a top-level `runnerId`.
 */
export type HostCommandInput<Command extends HostCommandName> = Command extends RunnerCommandName
  ? z.input<(typeof RUNNER_COMMAND_INPUT_SCHEMAS)[Command]>
  : (HostCommandInputRecord & { runnerId?: never }) | undefined;

/** The args after the command name of a host command call. Only a runner command needs them. */
export type HostCommandInvokeArgs<Command extends HostCommandName> =
  Command extends RunnerCommandName
    ? [args: HostCommandInput<Command>]
    : [args?: HostCommandInput<Command>];
