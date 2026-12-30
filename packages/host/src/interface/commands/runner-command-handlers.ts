import {
  transferReviewInputSchema,
  transferStartInputSchema,
  transferControlInputSchema,
  workspaceRefSchema,
  runnerTargetSchema,
  runnerRenameSchema,
  runnerTokenRefSchema,
  runnerTokenCreateSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { RunnerManagementPort } from "../../ports/runner-registry-port";
import { type HostCommandArgs, requireNoArgs, decodeCommandInput } from "./command-inputs";

export const createRunnerCommandHandlers = (
  service: RunnerManagementPort,
  transfer: import("../../ports/runner-transfer-port").RunnerTransferPort,
) => ({
  runner_transfer_review: (args: HostCommandArgs) =>
    decodeCommandInput(transferReviewInputSchema, args, "runner_transfer_review").pipe(
      Effect.flatMap(transfer.review),
    ),
  runner_transfer_start: (args: HostCommandArgs) =>
    decodeCommandInput(transferStartInputSchema, args, "runner_transfer_start").pipe(
      Effect.flatMap(transfer.start),
    ),
  runner_transfer_control: (args: HostCommandArgs) =>
    decodeCommandInput(transferControlInputSchema, args, "runner_transfer_control").pipe(
      Effect.flatMap(transfer.control),
    ),
  runner_transfers_read: (args: HostCommandArgs) =>
    decodeCommandInput(workspaceRefSchema, args, "runner_transfers_read").pipe(
      Effect.flatMap(transfer.read),
    ),
  runners_list: (args: HostCommandArgs) => {
    requireNoArgs("runners_list", args);
    return service.list();
  },
  runner_rename: (args: HostCommandArgs) =>
    decodeCommandInput(runnerRenameSchema, args, "runner_rename").pipe(
      Effect.flatMap(({ targetRunnerId, displayName }) =>
        service.rename(targetRunnerId, displayName),
      ),
    ),
  runner_revoke: (args: HostCommandArgs) =>
    decodeCommandInput(runnerTargetSchema, args, "runner_revoke").pipe(
      Effect.flatMap(({ targetRunnerId }) => service.revoke(targetRunnerId)),
    ),
  runner_forget_preview: (args: HostCommandArgs) =>
    decodeCommandInput(runnerTargetSchema, args, "runner_forget_preview").pipe(
      Effect.flatMap(({ targetRunnerId }) => service.previewForget(targetRunnerId)),
    ),
  runner_forget: (args: HostCommandArgs) =>
    decodeCommandInput(runnerTargetSchema, args, "runner_forget").pipe(
      Effect.flatMap(({ targetRunnerId }) => service.forget(targetRunnerId)),
    ),
  runner_token_list: (args: HostCommandArgs) => {
    requireNoArgs("runner_token_list", args);
    return service.listTokens();
  },
  runner_token_create: (args: HostCommandArgs) =>
    decodeCommandInput(runnerTokenCreateSchema, args ?? {}, "runner_token_create").pipe(
      Effect.flatMap(({ targetRunnerId }) => service.issueToken(targetRunnerId)),
    ),
  runner_token_revoke: (args: HostCommandArgs) =>
    decodeCommandInput(runnerTokenRefSchema, args, "runner_token_revoke").pipe(
      Effect.flatMap(({ tokenId }) => service.revokeToken(tokenId)),
    ),
});
