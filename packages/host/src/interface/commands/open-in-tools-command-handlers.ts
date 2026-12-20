import {
  openExternalUrlInputSchema,
  systemListOpenInToolsRequestSchema,
  systemOpenDirectoryInToolRequestSchema,
  systemOpenFileRequestSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { OpenInToolsService } from "../../application/system/open-in-tools-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { parseCommandInput } from "./command-inputs";

export const createOpenInToolsCommandHandlers = (service: OpenInToolsService) =>
  ({
    system_list_open_in_tools: (args) =>
      service.listOpenInTools(systemListOpenInToolsRequestSchema.parse(args ?? {})),
    system_open_directory_in_tool: (args) =>
      service
        .openDirectoryInTool(systemOpenDirectoryInToolRequestSchema.parse(args))
        .pipe(Effect.as({ ok: true })),
    system_open_file: (args) =>
      service
        .openFile(parseCommandInput(systemOpenFileRequestSchema, args, "system_open_file"))
        .pipe(Effect.as({ ok: true })),
    open_external_url: (args) => {
      const { url } = parseCommandInput(openExternalUrlInputSchema, args, "open_external_url");
      return service.openExternalUrl({ url }).pipe(Effect.as({ ok: true }));
    },
  }) satisfies HostCommandHandlerDefinitions;
