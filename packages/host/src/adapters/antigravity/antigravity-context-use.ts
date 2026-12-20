import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { AgentSessionContextUsage } from "@openducktor/contracts";
import type { AgentModelSelection } from "@openducktor/core";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import { toAntigravityContextUsage } from "./antigravity-session-updates";

/** The context use that Antigravity last reported for a session. ACP has no read for it. */
export class AntigravityContextUse {
  private latest: AgentSessionContextUsage | null = null;
  private readonly first = Promise.withResolvers<AgentSessionContextUsage>();

  get current(): AgentSessionContextUsage | null {
    return this.latest;
  }

  apply(
    update: Extract<SessionUpdate, { sessionUpdate: "usage_update" }>,
    model: AgentModelSelection | undefined,
  ): void {
    this.latest = toAntigravityContextUsage(update, model);
    this.first.resolve(this.latest);
  }

  /** Waits for the first report, which gives the context limit that a handoff needs. */
  waitForHandoff() {
    return Effect.promise(async () => this.latest ?? this.first.promise).pipe(
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () =>
          Effect.fail(
            new HostValidationError({
              field: "handoff",
              message:
                "Antigravity did not report its context limit. Retry the handoff or choose another model.",
            }),
          ),
      }),
    );
  }
}
