import { currentRunnerResult } from "../../../application/runners/observe-online-runner";
import { runnerFailure } from "../../../application/runners/runner-failure";
import {
  LOCAL_ATTACHMENT_BYTE_LIMIT,
  REMOTE_BROWSER_CAPABILITY,
  type ClientStreamResource,
  MEDIA_PREVIEW_CAPABILITY,
  localAttachmentStageInputSchema,
  stagedLocalAttachmentSchema,
} from "@openducktor/contracts";
import { RUNNER_STREAMS, type RunnerMediaRange } from "@openducktor/contracts/runner-link";
import { readWire } from "@openducktor/contracts/wire-reader";
import { Effect } from "effect";
import { z } from "zod";
import { decodeStageInput } from "../../../application/attachments/local-attachment-service";
import { HOST_ERRORS, HostOperationError, keepOrWrap } from "../../../effect/host-errors";
import { selectedRunner, type RunnerRegistryPort } from "../../../ports/runner-registry-port";
import { decodeCommandInput, type HostCommandArgs } from "../../commands/command-inputs";
import { readStreamBytes } from "../stream-bytes";

const asHostError = keepOrWrap(HOST_ERRORS);
const previewSchema = z.object({ name: z.string().min(1) });

export const createRunnerResources = (registry: RunnerRegistryPort) => ({
  streamRunner: (
    runnerId: string,
    resource: ClientStreamResource,
    transfer: (
      stream: import("../../../ports/runner-stream-port").RunnerStream,
      signal: AbortSignal,
    ) => Promise<void>,
  ) =>
    Effect.gen(function* () {
      const connection = yield* registry.resolve({ runnerId }, REMOTE_BROWSER_CAPABILITY);
      yield* registry.check(connection);
      yield* connection.link.exchange(resource, transfer).pipe(
        currentRunnerResult(registry, connection, "read"),
        Effect.mapError((error) => asHostError("runner.stream", error)),
      );
    }),
  stage: (args: HostCommandArgs) =>
    Effect.gen(function* () {
      const input = yield* decodeCommandInput(
        localAttachmentStageInputSchema,
        args,
        "workspace_stage_local_attachment",
      );
      const connection = yield* selectedRunner;
      if (connection.authority.runnerId !== input.runnerId)
        return yield* runnerFailure(input.runnerId, "runner_mismatch");
      if (input.browserUpload && !connection.capabilities.includes(REMOTE_BROWSER_CAPABILITY))
        return yield* runnerFailure(input.runnerId, "function_unavailable");
      const { name, bytes } = yield* decodeStageInput(input);
      yield* registry.check(connection);
      const { result } = yield* connection.link
        .exchange(
          {
            purpose: "attachment",
            name,
            size: bytes.length,
            ...(input.browserUpload && { browserUpload: input.browserUpload }),
          },
          (stream) => stream.write(bytes),
        )
        .pipe(
          currentRunnerResult(registry, connection, "write"),
          Effect.mapError((error) => asHostError("workspace_stage_local_attachment", error)),
        );
      const read = readWire(stagedLocalAttachmentSchema, result);
      if (read.status !== "read")
        return yield* new HostOperationError({
          operation: "workspace_stage_local_attachment",
          message: "The runner returned an invalid staged file reference.",
        });
      return read.data;
    }),
  streamMedia: (
    runnerId: string,
    range: RunnerMediaRange,
    write: (chunk: Uint8Array) => Promise<void>,
  ) =>
    Effect.gen(function* () {
      const connection = yield* registry.resolve({ runnerId }, MEDIA_PREVIEW_CAPABILITY);
      yield* connection.link
        .exchange({ purpose: "media", ...range }, async (stream) => {
          let remaining = range.end - range.start + 1;
          for (let chunk = await stream.read(); chunk; chunk = await stream.read()) {
            remaining -= chunk.length;
            if (remaining < 0) throw new Error("The runner exceeded the requested media range.");
            await write(chunk);
          }
          if (remaining !== 0) throw new Error("The runner sent an incomplete media range.");
        })
        .pipe(
          currentRunnerResult(registry, connection, "read"),
          Effect.mapError((error) => asHostError("media-preview", error)),
        );
    }),
  preview: (runnerId: string, path: string) =>
    Effect.gen(function* () {
      const connection = yield* registry.resolve({ runnerId }, RUNNER_STREAMS);
      const { value, result } = yield* connection.link
        .exchange({ purpose: "preview", path }, (stream) =>
          readStreamBytes(stream, LOCAL_ATTACHMENT_BYTE_LIMIT),
        )
        .pipe(
          currentRunnerResult(registry, connection, "read"),
          Effect.mapError((error) => asHostError("local-attachment-preview", error)),
        );
      const read = readWire(previewSchema, result);
      if (read.status !== "read")
        return yield* new HostOperationError({
          operation: "local-attachment-preview",
          message: "The runner returned invalid preview metadata.",
        });
      return { name: read.data.name, bytes: value };
    }),
});
