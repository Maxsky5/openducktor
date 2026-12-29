import { Effect } from "effect";
import type { AgentSessionPersistencePort } from "../../../ports/agent-session-persistence-port";
import type { SessionFactConsumer } from "../session-fact-consumer";
import { createSessionFactProducer } from "../session-fact-producer";

/**
 * The session facts of a live stream, saved in the same publication. A test reads the saved rows
 * when the publication returns, without a runner journal between the producer and the consumer.
 */
export const createInProcessSessionFacts = (
  consumer: Pick<SessionFactConsumer, "apply">,
): AgentSessionPersistencePort => {
  // The consumer reports a fault. A failed server save never rejects the live publication on the runner.
  return createSessionFactProducer(
    (fact) => Effect.asVoid(Effect.result(consumer.apply(fact))),
    () => true,
  );
};
