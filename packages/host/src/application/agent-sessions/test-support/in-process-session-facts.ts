import type { SessionFact } from "@openducktor/contracts/runner-link";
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
  const pending: SessionFact[] = [];
  const producer = createSessionFactProducer((fact) => pending.push(fact));
  return {
    observe: (envelope, provenance) =>
      producer
        .observe(envelope, provenance)
        .pipe(
          Effect.ensuring(
            Effect.suspend(() =>
              Effect.forEach(pending.splice(0), consumer.apply, { discard: true }),
            ),
          ),
        ),
  };
};
