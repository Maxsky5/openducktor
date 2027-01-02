import type { AgentSessionLiveRef } from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Effect } from "effect";
import type { TransferDependencies } from "./transfer-dependencies";
import { invalid } from "./transfer-problem";
import { type ReadyReview } from "./transfer-review";

export const verifyChildQueues = (
  queues: TransferDependencies["queues"],
  review: ReadyReview,
  refs: AgentSessionLiveRef[],
) =>
  Effect.gen(function* () {
    const sessions = review.ready.inspection.sessions;
    for (const [index, member] of sessions.entries()) {
      if (!member.parentId) continue;
      const seen = new Set<string>();
      let current = member;
      while (
        !review.family.members.some((m) => m.id === current.id && m.profileId === current.profileId)
      ) {
        const parent = sessions.find(
          (m) => m.id === current.parentId && m.profileId === current.profileId,
        );
        if (!parent || seen.has(current.id))
          return yield* invalid("Cannot verify parent of session " + member.id);
        seen.add(current.id);
        current = parent;
      }
      if (current !== member)
        yield* queues.verifyChild(agentSessionRefKey(refs[index]!), current.id);
    }
  });
