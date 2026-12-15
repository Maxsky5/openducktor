import { Context, Effect } from "effect";
import type {
  AgentSessionTurnRecord,
  AgentSessionTurnSessionKey,
  AgentSessionTurnStorePort,
} from "../../ports/agent-session-turn-store-port";

const HistoryTurns = Context.Reference<Map<string, AgentSessionTurnRecord[]> | undefined>(
  "@openducktor/host/HistoryTurns",
  { defaultValue: () => undefined },
);

/**
 * Runtime history, subagent restoration and reply verification share one read per session.
 * The next request must see new journal entries, including late delivery receipts.
 */
export const withHistoryTurnReads = Effect.updateService(
  HistoryTurns,
  (reads) => reads ?? new Map(),
);

export const readHistoryTurns = (
  store: Pick<AgentSessionTurnStorePort, "listTurns">,
  session: AgentSessionTurnSessionKey,
) =>
  Effect.gen(function* () {
    const reads = yield* HistoryTurns;
    if (!reads) return yield* store.listTurns(session);
    const key = JSON.stringify([session.runtimeKind, session.externalSessionId]);
    const saved = reads.get(key);
    if (saved) return saved;
    const turns = yield* store.listTurns(session);
    reads.set(key, turns);
    return turns;
  });
