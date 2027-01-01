import type { ServePortStream } from "../../../ports/runner-stream-port";
import type { BrowserService } from "../../../application/browser/browser-service-types";
import { LOCAL_ATTACHMENT_BYTE_LIMIT, REMOTE_MAX_REPLY_BYTES } from "@openducktor/contracts";
import { Effect } from "effect";
import type { RunnerAttachments } from "../../../application/attachments/local-attachment-service";
import type { TerminalService } from "../../../application/terminals/terminal-service";
import { HostValidationError } from "../../../effect/host-errors";
import type { OpenMediaFileStream } from "../../../ports/filesystem-port";
import type { RunnerStreamHandler } from "../../../ports/runner-stream-port";
import { hostCommandFailure } from "../../router/host-invoke-failure";
import { readStreamBytes } from "../stream-bytes";
import type { RunnerCommandRunner } from "./runner-command-runner";
import { serveTerminalStream } from "./runner-terminal-stream";

export const createRunnerResourceStreams =
  ({
    transfer,
    browser,
    servePortStream,
    attachments,
    commands,
    openMediaFileStream,
    terminals,
  }: {
    transfer: RunnerStreamHandler;
    browser: BrowserService;
    servePortStream: ServePortStream;
    attachments: RunnerAttachments;
    commands: RunnerCommandRunner;
    openMediaFileStream: OpenMediaFileStream;
    terminals: TerminalService;
  }): RunnerStreamHandler =>
  async (resource, stream, signal) => {
    try {
      switch (resource.purpose) {
        case "runner_transfer":
          return await transfer(resource, stream, signal);
        case "port":
          await servePortStream(resource, stream, signal);
          return { result: null };
        case "browser_view":
          await Effect.runPromise(browser.view(resource.tabId, resource.clientId, stream), {
            signal,
          });
          return { result: null };
        case "terminal":
          await serveTerminalStream(terminals, stream, signal);
          return { result: null };
        case "attachment": {
          if (resource.size > LOCAL_ATTACHMENT_BYTE_LIMIT)
            throw new HostValidationError({
              message: "Attachment payload exceeds the 32 MiB staging limit.",
            });
          const bytes = await readStreamBytes(stream, resource.size);
          if (bytes.length !== resource.size)
            throw new HostValidationError({
              message: "The attachment transfer ended before the file was complete.",
            });
          const file = { name: resource.name, bytes };
          const result = resource.browserUpload
            ? await Effect.runPromise(browser.stageUpload(resource.browserUpload, file), { signal })
            : await Effect.runPromise(attachments.stageBytes(file), { signal });
          return { result };
        }
        case "preview": {
          const { bytes, name } = await Effect.runPromise(attachments.preview(resource.path), {
            signal,
          });
          await stream.write(bytes);
          return { result: { name } };
        }
        case "media": {
          const file = await Effect.runPromise(openMediaFileStream({ ...resource, signal }), {
            signal,
          });
          for await (const bytes of file) await stream.write(bytes);
          return { result: null };
        }
        case "file": {
          const reply = await commands.invokeCommand(resource.command, resource.args, signal);
          if ("error" in reply) return reply;
          const bytes = Buffer.from(JSON.stringify(reply.result));
          if (bytes.length > REMOTE_MAX_REPLY_BYTES)
            return { error: { kind: "reply_too_large", limitBytes: REMOTE_MAX_REPLY_BYTES } };
          await stream.write(bytes);
          return { result: null };
        }
      }
    } catch (cause) {
      return hostCommandFailure(cause);
    }
  };
