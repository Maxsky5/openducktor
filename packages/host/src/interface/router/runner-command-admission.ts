import type { TransferIntent } from "../../application/transfers/transfer-intent";
import { transferIntent } from "./transfer-command";
import {
  CurrentLaunchPosition,
  type LaunchPosition,
} from "../../application/agent-sessions/agent-message-queue-admission";
import type { Scope } from "effect";
import {
  RUNNER_DURABLE_JOURNAL,
  RUNNER_PLACEMENT,
  RUNNER_SIDE_CHAT_START_ID,
} from "@openducktor/contracts/runner-link";
import {
  RUNNER_COMMAND_INPUT_SCHEMAS,
  agentChatRefSchema,
  isRunnerCommand,
  runnerIdSchema,
  settingsSnapshotSaveInputSchema,
  sideChatDiscardUnusedSchema,
  sideChatUpdateTitleSchema,
  taskCloseInputSchema,
  taskCreateInputSchema,
  workspaceIdSchema,
  workspaceProviderSetupRefSchema,
  type HostCommandInputRecord,
  type HostCommandName,
} from "@openducktor/contracts";
import { runnerCandidates } from "@openducktor/core";
import { Effect } from "effect";
import { z } from "zod";
import { runnerFailure } from "../../application/runners/runner-failure";
import { HostValidationError, type HostError } from "../../effect/host-errors";
import {
  checkoutCandidates,
  withRunner,
  type RunnerRegistryPort,
} from "../../ports/runner-registry-port";
import { referencesOtherRunner, resourceScope } from "../runner-link/server/resource-scope";
import { decodeCommandInput } from "../commands/command-inputs";
import { runnerCommandRoute, serverCommandRoutes } from "./runner-command-routes";
import type { CreateHostCommandRouterInput } from "./host-command-router";

type TargetOwner = {
  workspaceId: string;
  taskId?: string | undefined;
  sessionId?: string | undefined;
  sideChatId?: string | undefined;
};
type AdmissionServices = {
  transferGuard?: (
    intent: TransferIntent,
  ) => Effect.Effect<LaunchPosition | undefined, HostError, Scope.Scope>;
  registry: RunnerRegistryPort;
  owner(target: TargetOwner): Effect.Effect<string | null, HostError>;
  setupRunner(setupId: string): string | undefined;
};

const sourceSchema = z.object({ input: taskCreateInputSchema.pick({ repositorySource: true }) });
const setupSchema = z.object({ setupId: workspaceProviderSetupRefSchema.shape.setupId });
// Keep other fields for nested references. The command handler validates the full input.
const serverScopeSchema = z.looseObject({
  workspaceId: workspaceIdSchema.optional(),
  taskId: z.string().trim().min(1).optional(),
  parent: agentChatRefSchema.optional(),
  chat: agentChatRefSchema.optional(),
});
const invalid = () =>
  new HostValidationError({
    field: "runnerId",
    message: "Select the runner that owns this operation.",
  });

/** Read the same IDs as the command handler. Server-only work needs no runner scope. */
const readCommandScope = (
  command: HostCommandName,
  args: HostCommandInputRecord,
  setupRunner: AdmissionServices["setupRunner"],
) =>
  Effect.gen(function* () {
    if (isRunnerCommand(command)) {
      const input = yield* decodeCommandInput(RUNNER_COMMAND_INPUT_SCHEMAS[command], args, command);
      return {
        route: runnerCommandRoute(command),
        target: input.runnerId,
        sideChatId: undefined,
        ...resourceScope(input),
      } as const;
    }
    if (Object.hasOwn(args, "runnerId")) return yield* invalid();
    const route = serverCommandRoutes[command];
    if (route === "server" || (route === "optionalCheckout" && args.targetRunnerId == null))
      return null;
    if (route === "sideChat" || route === "sideChatTitle") {
      const chat = yield* decodeCommandInput(
        route === "sideChat" ? sideChatDiscardUnusedSchema : sideChatUpdateTitleSchema,
        args,
        command,
      );
      if ("action" in chat && chat.action === "rename") return null;
      return { route, target: undefined, sideChatId: chat.id, ...resourceScope(chat) } as const;
    }

    // Only task_close keeps the top-level task ID verbatim.
    const input = yield* decodeCommandInput(
      command === "task_close" ? taskCloseInputSchema : serverScopeSchema,
      args,
      command,
    );
    let target: string | undefined;
    if (route === "repositorySource") {
      const source = yield* decodeCommandInput(sourceSchema, args, command);
      target = source.input.repositorySource?.runnerId;
      if (!target) return null;
    } else if (route === "setup") {
      const { setupId } = yield* decodeCommandInput(setupSchema, args, command);
      target = setupRunner(setupId);
    } else if (args.targetRunnerId != null) {
      const parsed = runnerIdSchema.safeParse(args.targetRunnerId);
      if (!parsed.success) return yield* invalid();
      target = parsed.data;
    }
    const scope = resourceScope(input);
    if (route === "settings" && args.snapshot !== undefined) {
      const parsed = settingsSnapshotSaveInputSchema.safeParse(args.snapshot);
      if (!parsed.success)
        return yield* new HostValidationError({
          field: "snapshot",
          message: parsed.error.message,
        });
      for (const [id, patch] of Object.entries(parsed.data.workspaces ?? {})) {
        if (!patch.checkout) continue;
        scope.runnerIds.add(patch.checkout.runnerId);
        scope.workspaceIds.add(id);
      }
    }
    return { route, target, sideChatId: undefined, ...scope } as const;
  });

export const createRunnerCommandAdmission =
  ({
    registry,
    owner,
    setupRunner,
    transferGuard,
  }: AdmissionServices): NonNullable<CreateHostCommandRouterInput["admit"]> =>
  (command, input, operation) =>
    Effect.scoped(
      Effect.gen(function* () {
        const intent = transferGuard ? yield* transferIntent(command, input ?? {}) : undefined;
        const position = transferGuard && intent ? yield* transferGuard(intent) : undefined;
        const work = position
          ? Effect.provideService(operation, CurrentLaunchPosition, position)
          : operation;
        const scope = yield* readCommandScope(command, input ?? {}, setupRunner);
        if (!scope) return yield* work;

        const { route, target, runnerIds, workspaceIds, taskId, sessionId, sideChatId } = scope;
        const workspaceId = workspaceIds.values().next().value;
        const ownerId =
          workspaceId && (taskId || sessionId || sideChatId)
            ? yield* owner({ workspaceId, taskId, sessionId, sideChatId })
            : null;
        // An unassigned task has no worktree or saved sessions to clean up.
        if (route === "owner" && !ownerId) return yield* work;
        if (target && ownerId && ownerId !== target)
          return yield* runnerFailure(ownerId, "runner_mismatch");
        let runnerId = target ?? ownerId ?? runnerIds.values().next().value;
        if (runnerId && referencesOtherRunner(runnerIds, runnerId))
          return yield* runnerFailure(runnerId, "runner_mismatch");
        if (!runnerId && route === "checkout" && workspaceId) {
          const candidates = yield* checkoutCandidates(registry, workspaceId);
          if (candidates.length === 1) runnerId = candidates[0]!.runnerId;
        }
        if (!runnerId && route === "embeddedCheckout" && workspaceId) {
          // A board shows the workflow files of an only checkout on the disk of the server. It never
          // waits on the link of a remote runner.
          const [only, ...others] = yield* checkoutCandidates(registry, workspaceId);
          if (!others.length && only?.kind === "embedded" && only.status === "online")
            runnerId = only.runnerId;
        }
        if (!runnerId && route === "settings") {
          const candidates = runnerCandidates((yield* registry.list()).runners);
          if (candidates.length === 1 && candidates[0]?.status === "online")
            runnerId = candidates[0].runnerId;
        }
        if (!runnerId) return yield* work;
        const requiresBinding = route !== "attachCheckout" && route !== "setup";
        const needsReplay =
          route === "replay" ||
          route === "ownerWithReplay" ||
          route === "taskStart" ||
          route === "sideChatStart";
        const connection = yield* registry.resolve(
          { runnerId, workspaceId: requiresBinding ? workspaceId : undefined },
          needsReplay ? RUNNER_DURABLE_JOURNAL : undefined,
        );
        if (connection.authority.kind === "remote" && route === "localShell")
          return yield* new HostValidationError({
            field: "runnerId",
            message:
              "This action requires the local shell. Select a repository folder on the host computer.",
          });
        if (
          (route === "taskStart" && !connection.capabilities.includes(RUNNER_PLACEMENT)) ||
          (route === "sideChatStart" &&
            !connection.capabilities.includes(RUNNER_SIDE_CHAT_START_ID))
        )
          return yield* runnerFailure(runnerId, "function_unavailable");
        if (requiresBinding)
          for (const id of workspaceIds)
            if (id !== workspaceId) yield* registry.check(connection, id);
        return yield* withRunner(connection, work);
      }),
    );
