import {
  type TerminalCloseResponse,
  terminalRestartRequestSchema,
  terminalCloseRequestSchema,
  terminalCreateRequestSchema,
  terminalListRequestSchema,
  terminalPreparePathInputRequestSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { TerminalService } from "../../application/terminals/terminal-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { parseCommandInput } from "./command-inputs";

export const createTerminalCommandHandlers = (
  terminalService: Pick<
    TerminalService,
    "close" | "create" | "list" | "preparePathInput" | "restart"
  >,
) =>
  ({
    terminal_create: (args) =>
      terminalService.create(
        parseCommandInput(terminalCreateRequestSchema, args, "terminal_create"),
      ),
    terminal_list: (args) =>
      terminalService.list(
        parseCommandInput(terminalListRequestSchema, args, "terminal_list").filter,
      ),
    terminal_prepare_path_input: (args) =>
      terminalService.preparePathInput(
        parseCommandInput(
          terminalPreparePathInputRequestSchema,
          args,
          "terminal_prepare_path_input",
        ),
      ),
    terminal_restart: (args) =>
      terminalService.restart(
        parseCommandInput(terminalRestartRequestSchema, args, "terminal_restart"),
      ),
    terminal_close: (args) =>
      terminalService
        .close(parseCommandInput(terminalCloseRequestSchema, args, "terminal_close"))
        .pipe(
          Effect.map((list) => ({ closed: true, list }) satisfies TerminalCloseResponse),
          Effect.catchIf(
            (failure) => failure.code === "confirmation_required",
            () =>
              Effect.succeed({
                closed: false,
                confirmationRequired: true,
              } satisfies TerminalCloseResponse),
          ),
        ),
  }) satisfies HostCommandHandlerDefinitions;
