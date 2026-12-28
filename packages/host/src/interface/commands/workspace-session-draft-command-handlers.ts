import { workspaceSessionDraftRefInputSchema } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { TerminalService } from "../../application/terminals/terminal-service";
import type { WorkspaceSessionDraftRelease } from "../../application/workspaces/workspace-session-draft-release";
import type { WorkspaceSessionLaunchService } from "../../application/workspaces/workspace-session-launch-service";
import type { HostError } from "../../effect/host-errors";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { type HostCommandArgs, parseCommandInput } from "./command-inputs";

export const createWorkspaceSessionDraftCommandHandlers = (
  release: WorkspaceSessionDraftRelease,
  terminals: Pick<TerminalService, "listBusyInWorkspaceSession">,
) =>
  ({
    workspace_session_draft_busy_terminals: (args) =>
      terminals.listBusyInWorkspaceSession(
        parseCommandInput(
          workspaceSessionDraftRefInputSchema,
          args,
          "workspace_session_draft_busy_terminals",
        ),
      ),
    workspace_session_draft_release: (args) =>
      release(
        parseCommandInput(
          workspaceSessionDraftRefInputSchema,
          args,
          "workspace_session_draft_release",
        ),
      ),
  }) satisfies HostCommandHandlerDefinitions;

/**
 * The server end of a draft release. The runner closes the tools, but the server runs the launch of
 * the draft, so it relays the release after that launch ends.
 */
export const createDraftReleaseAfterLaunchHandlers = (
  { releaseDraft }: Pick<WorkspaceSessionLaunchService, "releaseDraft">,
  relay: (args: HostCommandArgs) => Effect.Effect<boolean, HostError>,
  /** The runner can go offline during the launch, which must not stop the host. */
  logFailure: (message: string) => Effect.Effect<void>,
) =>
  ({
    workspace_session_draft_release: (args) =>
      releaseDraft(
        parseCommandInput(
          workspaceSessionDraftRefInputSchema,
          args,
          "workspace_session_draft_release",
        ),
        relay(args),
        (cause) => logFailure(`Could not close the tools of a session draft. ${cause.message}`),
      ),
  }) satisfies HostCommandHandlerDefinitions;
