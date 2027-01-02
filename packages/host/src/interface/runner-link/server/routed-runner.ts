import { currentRunnerResult } from "../../../application/runners/observe-online-runner";
import {
  hasForeignRunner,
  referencesOtherRunner,
  resourceScope,
  type RunnerReply,
} from "./resource-scope";
import { parseChannelJson, decodeChannelBody } from "@openducktor/contracts/channel";
import { readStreamBytes } from "../stream-bytes";
import {
  RUNNER_TRANSFER_CAPABILITY,
  GIT_FILE_PATCH_CAPABILITY,
  MEDIA_PREVIEW_CAPABILITY,
  REMOTE_BROWSER_CAPABILITY,
  USAGE_SOURCES_CAPABILITY,
  RUNNER_RESOURCES_CAPABILITY,
  REMOTE_MAX_REPLY_BYTES,
  isHostReadCommand,
  type HostCommandInputRecord,
  type RelayedRunnerCommandName,
} from "@openducktor/contracts";
import {
  RUNNER_READ_OPERATIONS,
  RUNNER_CHECKOUTS,
  RUNNER_DURABLE_JOURNAL,
  RUNNER_REPLAY_OPERATIONS,
  RUNNER_PLACEMENT,
  RUNNER_SIDE_CHAT_START_ID,
  RUNNER_USAGE_WINDOW,
  RUNNER_WORKTREE_FETCH_CAPABILITY,
  RUNNER_MERGE_TARGET_CAPABILITY,
  RUNNER_TASK_RESTORE_CAPABILITY,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { z } from "zod";
import { runnerFailure } from "../../../application/runners/runner-failure";
import { HostOperationError } from "../../../effect/host-errors";
import type { RunnerCallsPort } from "../../../ports/runner-port";
import {
  CurrentRunner,
  runnerRequired,
  selectedRunner,
  type RunnerConnection,
  type RunnerRegistryPort,
} from "../../../ports/runner-registry-port";
import { decodeRunnerLinkError } from "../runner-link-error-codec";

const workspaceFetchRemoteInput = z.object({
  newWorktree: z.object({ fetchRemote: z.string() }),
});

const requiredCapabilities = (command: string, args: HostCommandInputRecord): readonly string[] => {
  switch (command) {
    case "git_get_file_patch":
      return [GIT_FILE_PATCH_CAPABILITY];
    case "browser_tab_open":
      return args.page === "host" ? [REMOTE_BROWSER_CAPABILITY] : [];
    case "filesystem_read_text_file":
      return args.mediaPreview === true ? [MEDIA_PREVIEW_CAPABILITY] : [];
    case "git.listBranches":
      return args.remote !== undefined ? [RUNNER_TASK_RESTORE_CAPABILITY] : [];
    case "taskGit.updateMergeTarget":
    case "taskGit.undoOutdatedMerge":
      return [RUNNER_MERGE_TARGET_CAPABILITY];
    case "worktreeStart.inspectTask":
      return args.fetchRemote !== undefined ? [RUNNER_WORKTREE_FETCH_CAPABILITY] : [];
    case "worktreeStart.inspectWorkspaceRepository":
      return workspaceFetchRemoteInput.safeParse(args).success
        ? [RUNNER_WORKTREE_FETCH_CAPABILITY]
        : [];
    case "worktreeStart.prepareTask":
      return [
        ...(args.restoreFrom !== undefined ? [RUNNER_TASK_RESTORE_CAPABILITY] : []),
        ...(args.environment !== undefined ? [RUNNER_CHECKOUTS] : []),
      ];
    case "worktreeStart.prepareWorkspace":
    case "taskCleanup.removeWorktrees":
    case "taskCleanup.removeMergedCloseState":
      return args.environment !== undefined ? [RUNNER_CHECKOUTS] : [];
    case "worktreeStart.restoreWorkspace": {
      const capabilities: string[] = [];
      if (args.fetchRemote !== undefined) capabilities.push(RUNNER_WORKTREE_FETCH_CAPABILITY);
      if (args.environment !== undefined) capabilities.push(RUNNER_CHECKOUTS);
      return capabilities;
    }
    case "filesystem.sessionEntry":
    case "checkouts.clone":
    case "git_cancel_clone":
    case "checkouts.updateTrust":
      return [RUNNER_CHECKOUTS];
    case "runnerSettings.commitReviewed":
      return Array.isArray(args.checkouts) && args.checkouts.length ? [RUNNER_CHECKOUTS] : [];
    case "placement.inspect":
      return [RUNNER_PLACEMENT];
    case "usage.read":
      return [RUNNER_USAGE_WINDOW];
    case "usage_sources_list":
      return [USAGE_SOURCES_CAPABILITY];
    case "runner_resources_read":
      return [RUNNER_RESOURCES_CAPABILITY];
    case "live.startSession":
    case "live.forkSession":
      return args.sideChat ? [RUNNER_SIDE_CHAT_START_ID] : [];
    default:
      return [];
  }
};

/**
 * A lost reply of these commands leaves no change to check: each call builds its view again or
 * closes its temporary session. They are not host reads, because a cancel must not stop them.
 */
const REPEATABLE_COMMANDS: ReadonlySet<string> = new Set<RelayedRunnerCommandName>([
  "agent_assets_mcp_connections",
  "agent_session_live_refresh",
  "filesystem_refresh_tree",
]);
const isRead = (command: string) =>
  RUNNER_READ_OPERATIONS.has(command) ||
  isHostReadCommand(command) ||
  REPEATABLE_COMMANDS.has(command);

const checkedConnection = (
  registry: RunnerRegistryPort,
  command: string,
  args: HostCommandInputRecord,
) =>
  Effect.gen(function* () {
    const scope = resourceScope(args);
    const pinned = yield* CurrentRunner;
    const runnerId = pinned?.authority.runnerId ?? scope.runnerIds.values().next().value;
    if (!runnerId) return yield* runnerRequired(command);
    if (referencesOtherRunner(scope.runnerIds, runnerId))
      return yield* runnerFailure(runnerId, "runner_mismatch");
    const capabilities = requiredCapabilities(command, args);
    const connection = pinned ?? (yield* registry.resolve({ runnerId }, capabilities[0]));
    if (
      capabilities.some((capability) => !connection.capabilities.includes(capability)) ||
      (RUNNER_REPLAY_OPERATIONS.has(command) &&
        !connection.capabilities.includes(RUNNER_DURABLE_JOURNAL))
    )
      return yield* runnerFailure(runnerId, "function_unavailable");
    // Creation and confirmation precede the binding. The setup service checks the canonical folder.
    // A machine that the server forgot can keep the checkout of a binding that is gone.
    const unbound =
      command === "checkouts.create" ||
      command === "checkouts.clone" ||
      command === "checkouts.forget";
    if (unbound || !scope.workspaceIds.size) yield* registry.check(connection);
    else
      for (const workspaceId of scope.workspaceIds) yield* registry.check(connection, workspaceId);
    return connection;
  });

const resultOf = <A extends RunnerReply>(
  registry: RunnerRegistryPort,
  connection: RunnerConnection,
  command: string,
  work: Effect.Effect<A, Error>,
) => {
  const { runnerId } = connection.authority;
  return work.pipe(
    currentRunnerResult(registry, connection, isRead(command) ? "read" : "write"),
    Effect.tap((result) => {
      if (command.startsWith("live.") && hasForeignRunner(result, runnerId))
        return Effect.fail(runnerFailure(runnerId, "runner_mismatch"));
      return Effect.void;
    }),
  );
};

export const createRoutedRunnerCalls = (registry: RunnerRegistryPort): RunnerCallsPort => ({
  runner: {
    invoke: (name, input, options) =>
      Effect.flatMap(checkedConnection(registry, name, input), (connection) => {
        const onEvent = options?.onEvent;
        const request = connection.link.runner.invoke(name, input, {
          onEvent: onEvent
            ? (event) => {
                if (registry.isCurrent(connection)) onEvent(event);
              }
            : undefined,
        });
        return resultOf(registry, connection, name, request);
      }),
    readError: decodeRunnerLinkError,
  },
  relayCommand: (command, args) =>
    Effect.flatMap(checkedConnection(registry, command, args), (connection) => {
      if (
        command === "local_image_read" &&
        args.screenshot &&
        !connection.capabilities.includes(RUNNER_TRANSFER_CAPABILITY)
      ) {
        args = { runnerId: args.runnerId, path: args.path };
      }
      if (
        command === "local_image_read" ||
        command === "session_html_preview_read" ||
        command === "filesystem_read_text_file" ||
        command === "agent_session_read_generated_image"
      )
        return resultOf(
          registry,
          connection,
          command,
          connection.link
            .exchange({ purpose: "file", command, args }, (stream) =>
              readStreamBytes(stream, REMOTE_MAX_REPLY_BYTES),
            )
            .pipe(
              Effect.flatMap(({ value }) =>
                Effect.try({
                  try: () => parseChannelJson(decodeChannelBody(value), "runner file result"),
                  catch: (cause) =>
                    new HostOperationError({
                      operation: command,
                      message: "The runner sent an invalid file response.",
                      cause,
                    }),
                }),
              ),
            ),
        );
      return resultOf(registry, connection, command, connection.link.relayCommand(command, args));
    }),
  awaitJournalApplied: (cursor) =>
    Effect.flatMap(selectedRunner, ({ link }) => link.awaitJournalApplied(cursor)),
});
