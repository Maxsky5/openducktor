import {
  runnerTargetSchema,
  runnerRenameSchema,
  runnerTokenRefSchema,
  runnerTokenCreateSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { RunnerManagementPort } from "../../ports/runner-registry-port";
import { type HostCommandArgs, requireNoArgs, decodeCommandInput } from "./command-inputs";

export const createRunnerCommandHandlers = (service: RunnerManagementPort) => ({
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
