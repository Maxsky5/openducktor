import { createGeneratedImageReadService } from "../../application/agent-sessions/generated-image-read-service";
import type { RuntimeDefinitionsService } from "../../application/runtimes/runtime-definitions-service";
import {
  requireRecordedSessionDirectory,
  type RuntimeHistoryWorkingDirectoryDependencies,
} from "../../application/runtimes/runtime-history-working-directory";
import { createGeneratedImageCommandHandlers } from "../../interface/commands/generated-image-command-handlers";
import type { AgentSessionLiveAdapterRegistryPort } from "../../ports/agent-session-live-adapter-port";
import type { GeneratedImageFilePort } from "../../ports/generated-image-file-port";

export const createNodeImageCommandHandlers = (
  registry: AgentSessionLiveAdapterRegistryPort,
  files: GeneratedImageFilePort,
  definitions: RuntimeDefinitionsService,
  directories: RuntimeHistoryWorkingDirectoryDependencies,
  resolveSessionProfileId?: Parameters<typeof createGeneratedImageReadService>[4],
) =>
  createGeneratedImageCommandHandlers(
    createGeneratedImageReadService(
      registry,
      files,
      definitions,
      (ref) => requireRecordedSessionDirectory(directories, ref),
      resolveSessionProfileId,
    ),
  );
