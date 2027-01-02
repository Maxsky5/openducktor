import type { HostEventEnvelope } from "@openducktor/contracts";
import type {
  ServerRequestEvent,
  ServerRequestInput,
  ServerRequestName,
  ServerRequestResult,
  SessionFact,
} from "@openducktor/contracts/runner-link";
import type { HostError } from "../effect/host-errors";
import type { Effect } from "effect";

/**
 * A runner reads server data and reports to the server through this port. It never reaches the
 * services of the server in another way.
 */
export type ServerRequestPort = {
  /**
   * `onEvent` gets each event of the request, such as an admission, before the result. `onSend`
   * runs when the request goes out. After it, a failure can hide work that the server did.
   */
  request<Name extends ServerRequestName>(
    name: Name,
    input: ServerRequestInput<Name>,
    options?: {
      onEvent?: ((event: ServerRequestEvent<Name>) => void) | undefined;
      onSend?: (() => void) | undefined;
    },
  ): Effect.Effect<ServerRequestResult<Name>, Error>;
};

/** The session fact journal of a runner. The server applies each fact in cursor order. */
export type SessionFactJournalPort = {
  /** Journals one fact. A sealed journal refuses it. */
  append(fact: SessionFact): Effect.Effect<void, HostError>;
  /** The cursor of the last journaled fact. */
  lastCursor(): Effect.Effect<number, HostError>;
  /** Refuses later facts and returns the cursor of the last fact. */
  seal(): Effect.Effect<number, HostError>;
};

/** What a runner uses of its runner link. */
export type ServerLinkPort = {
  /** A standalone runner gets a new identity on each authenticated connection. */
  readonly connection?: { readonly online: boolean } | undefined;
  readonly displayName?: string | undefined;
  /** The runner calls server requests through this port. */
  readonly server: ServerRequestPort;
  /** True when the server of the current link, or else of the last link, has the capability. */
  serverSupports(capability: string): boolean;
  /** The runner sends one host event to the server. */
  publishHostEvent(envelope: HostEventEnvelope): void;
  /**
   * Sends the host events that `publication` publishes as one batch. The server gives the live
   * changes of a batch to its message queues together, so a pause applies before a release of the
   * same batch. A batch that starts while another batch is open joins it.
   */
  batchHostEvents<A, E, R>(publication: Effect.Effect<A, E, R>): Effect.Effect<A, E, R>;
  /** The session fact journal of the runner. */
  readonly journal: SessionFactJournalPort;
};
