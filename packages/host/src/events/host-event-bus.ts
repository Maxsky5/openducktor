import type {
  HostEventChannel,
  HostEventEnvelope,
  HostEventEnvelopeFor,
} from "@openducktor/contracts";

export type HostEventListener<Channel extends HostEventChannel = HostEventChannel> = (
  envelope: HostEventEnvelopeFor<Channel>,
) => void;
export type HostEventUnsubscribe = () => void;
type HostEventDeliveryFailure = {
  channel: HostEventChannel;
  cause: unknown;
};
export type HostEventDeliveryReporter = {
  report(failure: HostEventDeliveryFailure): void;
};

export type HostEventBusPort = {
  publish(envelope: HostEventEnvelope): void;
  subscribe<Channel extends HostEventChannel>(
    channel: Channel,
    listener: HostEventListener<Channel>,
  ): HostEventUnsubscribe;
};

export const createHostEventBus = (reporter: HostEventDeliveryReporter): HostEventBusPort => {
  const listenersByChannel = new Map<HostEventChannel, Set<HostEventListener>>();

  function subscribe<Channel extends HostEventChannel>(
    channel: Channel,
    listener: HostEventListener<Channel>,
  ): HostEventUnsubscribe;
  // `publish` gives a listener only the envelopes of its channel, so the map needs no channel type.
  function subscribe(channel: HostEventChannel, listener: HostEventListener): HostEventUnsubscribe {
    const listeners = listenersByChannel.get(channel) ?? new Set<HostEventListener>();
    listeners.add(listener);
    listenersByChannel.set(channel, listeners);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    publish(envelope) {
      const listeners = listenersByChannel.get(envelope.channel);
      if (!listeners) {
        return;
      }

      // oxlint-disable-next-line unicorn/no-useless-spread -- listeners can unsubscribe during delivery
      for (const listener of [...listeners]) {
        try {
          listener(envelope);
        } catch (cause) {
          reporter.report({ channel: envelope.channel, cause });
        }
      }
    },
    subscribe,
  };
};
