import {
  localAttachmentPathInputSchema,
  type LocalImageReadInput,
  localImageReadInputSchema,
} from "@openducktor/contracts";
import type { LocalAttachmentService } from "../../application/attachments/local-attachment-service";
import { HostValidationError } from "../../effect/host-errors";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { type HostCommandArgs, parseCommandInput } from "./command-inputs";
const parseLocalImageInput = (args: HostCommandArgs): LocalImageReadInput => {
  const parsed = localImageReadInputSchema.safeParse(args);
  if (!parsed.success)
    throw new HostValidationError({
      field: "local_image_read",
      message: "The image request needs the absolute path of an image file.",
      cause: parsed.error,
    });
  return parsed.data;
};

export const createLocalAttachmentCommandHandlers = (
  localAttachmentService: LocalAttachmentService,
) =>
  ({
    local_image_read: (args) => localAttachmentService.readImage(parseLocalImageInput(args)),
    workspace_resolve_local_attachment_path: (args) =>
      localAttachmentService.resolve(
        parseCommandInput(
          localAttachmentPathInputSchema,
          args,
          "workspace_resolve_local_attachment_path",
        ),
      ),
  }) satisfies HostCommandHandlerDefinitions;
