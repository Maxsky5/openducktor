import { Effect } from "effect";
import { createLiveSessionAdapterRegistry } from "../adapters/agent-sessions/live-session-adapter-registry";
import {
  createAgentSessionLiveStateService,
  type CreateAgentSessionLiveStateServiceInput,
} from "../application/agent-sessions/agent-session-live-state-service";
import { createInMemoryProcessStartAdmission } from "./in-memory-process-start-admission";
import { unbatchedPublications } from "./live-publication-test-double";

/**
 * The live state service of a test: an empty adapter registry, an open admission, a silent fault
 * log, and no reader of its publications. A test passes only the ports that it uses.
 */
export const createTestLiveStateService = (
  overrides: Partial<CreateAgentSessionLiveStateServiceInput> = {},
) =>
  createAgentSessionLiveStateService({
    readModelPreferences: (_, id) => Effect.succeed({ name: id }),
    processStartAdmission: createInMemoryProcessStartAdmission(),
    batchPublications: unbatchedPublications,
    runtimeAdmission: { admit: (_profileId, effect) => effect },
    adapterRegistry: createLiveSessionAdapterRegistry(),
    faultLog: () => Effect.void,
    publish: () => {},
    ...overrides,
  });
