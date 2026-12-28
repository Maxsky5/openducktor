import { requireShared } from "../workspaces/shared-repo-settings-reads";
import type { TerminalCreateResponse, TerminalRunActionRequest } from "@openducktor/contracts";
import { Data, Effect } from "effect";
import type { StartedCommandTerminal, TerminalCommandRequest } from "../terminals/terminal-command";
import type { TerminalServiceError } from "../terminals/terminal-service-error";
import type {
  WorkspaceSettingsError,
  WorkspaceSettingsService,
} from "../workspaces/workspace-settings-model";
import { actionCommandLines, type RepoActionHasNoCommandError } from "./repo-action-command";

export class RepoActionNotFoundError extends Data.TaggedError("RepoActionNotFoundError")<{
  readonly actionId: string;
  readonly workspaceId: string;
  readonly message: string;
}> {}

type RepoActionRunError =
  | RepoActionHasNoCommandError
  | RepoActionNotFoundError
  | TerminalServiceError
  | WorkspaceSettingsError;

export type RepoActionService = {
  /** Runs a saved action in a new terminal. The terminal continues as a normal shell. */
  run(request: TerminalRunActionRequest): Effect.Effect<TerminalCreateResponse, RepoActionRunError>;
};

/** Starts the terminal of an action. The action needs only the terminal that it opens. */
export type RepoActionTerminals = {
  startCommand(
    request: Omit<TerminalCommandRequest, "onResult">,
  ): Effect.Effect<Pick<StartedCommandTerminal, "response">, TerminalServiceError>;
};

export const createRepoActionService = ({
  terminals,
  settings,
}: {
  terminals: RepoActionTerminals;
  settings: Pick<WorkspaceSettingsService, "readRepoSettings">;
}): RepoActionService => ({
  run: (request) =>
    Effect.gen(function* () {
      const repoConfig = yield* requireShared(yield* settings.readRepoSettings(request.context), [
        "actions",
        "environment",
      ]);
      const action = repoConfig.actions.items.find(
        (candidate) => candidate.id === request.actionId,
      );
      if (!action) {
        return yield* new RepoActionNotFoundError({
          actionId: request.actionId,
          workspaceId: request.context.workspaceId,
          message:
            "This action no longer exists in the repository settings. Select another action.",
        });
      }
      const commandLines = yield* actionCommandLines(action);
      const started = yield* terminals.startCommand({
        runnerId: request.runnerId,
        context: request.context,
        workingDir: request.workingDir,
        label: action.name,
        commandLines,
        environment: repoConfig.environment,
        startedBy: "user",
      });
      return started.response;
    }),
});
