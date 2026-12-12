import type { HandoffContextPrefix } from "@openducktor/contracts";
import type { RUNTIME_HOST_SERVER_REQUESTS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { createRuntimeHandoffCommands } from "../../../application/agent-sessions/runtime-handoff-command";
import type { HostError } from "../../../effect/host-errors";
import type { OperationHandlers } from "../runner-link-operations";

/** The server requests of the live sessions and the runtimes of a runner. */
export type RuntimeHostServerRequestHandlers = OperationHandlers<
  typeof RUNTIME_HOST_SERVER_REQUESTS
>;

type HandoffReceipts = Pick<ReturnType<typeof createRuntimeHandoffCommands>, "readReceipt">;

/**
 * Serves the handoff receipts of the runtime handoffs of the server. They come from a service that
 * the server builds after the runner link.
 */
export const createRuntimeHostServerRequests = (
  handoff: () => HandoffReceipts | undefined,
): RuntimeHostServerRequestHandlers => ({
  "handoff.receiptRead": (event): Effect.Effect<HandoffContextPrefix | null, HostError> =>
    handoff()?.readReceipt(event) ?? Effect.succeed(null),
});
