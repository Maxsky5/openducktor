import {
  encodeHostChannelFrame,
  type HostEventChannel,
  type HostEventEnvelope,
  hostEventStreamEventName,
  parseHostEventChannel,
} from "@openducktor/contracts";
import type { HostEventBusPort, HostEventListener, HostEventUnsubscribe } from "@openducktor/host";
import { WebResourceError } from "./effect/web-errors";

/** A host event, retained as the host channel frame that every channel sends. */
export type BufferedHostEvent = {
  id: number;
  frame: Uint8Array;
  eventName: string;
};
export type BufferedHostEventReplay = {
  events: BufferedHostEvent[];
  /** Event names whose missed events are no longer retained. */
  gaps: string[];
};
export type BufferedHostEventDeliveryReporter = {
  report(failure: { channel: HostEventChannel; cause: unknown }): void;
};
type ReplayBuffer = {
  events: Array<BufferedHostEvent | undefined>;
  head: number;
  bytes: number;
  evictedThroughId: number;
};
export type ReplayLimits = { events: number; bytes: number; totalBytes: number };

const DEFAULT_REPLAY_LIMITS: ReplayLimits = {
  events: 4096,
  bytes: 2 * 1024 * 1024,
  totalBytes: 16 * 1024 * 1024,
};

const deliverToListeners = <T>(
  listeners: ReadonlySet<(event: T) => void> | undefined,
  event: T,
  reportDeliveryFailure: (cause: unknown) => void,
): void => {
  if (!listeners || listeners.size === 0) {
    return;
  }
  if (listeners.size === 1) {
    const listener = listeners.values().next().value;
    if (listener) {
      try {
        listener(event);
      } catch (cause) {
        reportDeliveryFailure(cause);
      }
    }
    return;
  }
  // oxlint-disable-next-line unicorn/no-useless-spread -- listeners can unsubscribe during delivery
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch (cause) {
      reportDeliveryFailure(cause);
    }
  }
};

/**
 * Retains recent host events for channel reconnects. Each event name has its own buffer, so a busy
 * repository or channel cannot evict the events of another one until all buffers reach
 * `totalBytes`.
 */
export class BufferedHostEventStream {
  /** Event IDs are valid only for this host process. */
  readonly hostEpoch = crypto.randomUUID();
  private nextId = 0;
  private totalBytes = 0;
  private readonly buffers = new Map<string, ReplayBuffer>();
  private readonly listeners = new Set<(event: BufferedHostEvent) => void>();

  constructor(private readonly limits: ReplayLimits = DEFAULT_REPLAY_LIMITS) {}

  currentEventId(): number {
    return this.nextId;
  }

  emit(envelope: HostEventEnvelope, reportDeliveryFailure: (cause: unknown) => void): void {
    this.nextId += 1;
    const eventName = hostEventStreamEventName(envelope);
    const event: BufferedHostEvent = {
      id: this.nextId,
      frame: encodeHostChannelFrame(
        { type: "host_event", id: this.nextId, name: eventName },
        JSON.stringify(envelope),
      ),
      eventName,
    };
    this.retain(event);
    deliverToListeners(this.listeners, event, reportDeliveryFailure);
  }

  /** Returns the retained events after `lastSeenId` in publication order. */
  replayAfter(lastSeenId: number): BufferedHostEventReplay {
    const events: BufferedHostEvent[] = [];
    const gaps: string[] = [];
    for (const [eventName, buffer] of this.buffers) {
      if (buffer.evictedThroughId > lastSeenId) gaps.push(eventName);
      for (let index = buffer.head; index < buffer.events.length; index += 1) {
        const event = buffer.events[index];
        if (event && event.id > lastSeenId) events.push(event);
      }
    }
    events.sort((left, right) => left.id - right.id);
    return { events, gaps };
  }

  subscribe(listener: (event: BufferedHostEvent) => void): HostEventUnsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private retain(event: BufferedHostEvent): void {
    let buffer = this.buffers.get(event.eventName);
    if (!buffer) {
      buffer = { events: [], head: 0, bytes: 0, evictedThroughId: 0 };
      this.buffers.set(event.eventName, buffer);
    }
    buffer.events.push(event);
    buffer.bytes += event.frame.byteLength;
    this.totalBytes += event.frame.byteLength;
    while (
      buffer.events.length - buffer.head > this.limits.events ||
      buffer.bytes > this.limits.bytes
    ) {
      this.evictFirst(buffer);
    }
    // The total limit evicts the oldest retained event of any event name.
    while (this.totalBytes > this.limits.totalBytes) {
      let oldest: ReplayBuffer | null = null;
      let oldestId = Infinity;
      for (const candidate of this.buffers.values()) {
        const firstId = candidate.events[candidate.head]?.id;
        if (firstId !== undefined && firstId < oldestId) {
          oldest = candidate;
          oldestId = firstId;
        }
      }
      if (!oldest) break;
      this.evictFirst(oldest);
    }
  }

  private evictFirst(buffer: ReplayBuffer): void {
    const evicted = buffer.events[buffer.head];
    if (!evicted) return;
    buffer.events[buffer.head] = undefined;
    buffer.head += 1;
    buffer.bytes -= evicted.frame.byteLength;
    this.totalBytes -= evicted.frame.byteLength;
    buffer.evictedThroughId = evicted.id;
    if (buffer.head >= 1024 && buffer.head * 2 >= buffer.events.length) {
      buffer.events = buffer.events.slice(buffer.head);
      buffer.head = 0;
    }
  }
}

export class BufferedHostEventBus implements HostEventBusPort {
  private readonly eventStream = new BufferedHostEventStream();
  private readonly listenersByChannel = new Map<HostEventChannel, Set<HostEventListener>>();
  private readonly failureListeners = new Set<BufferedHostEventDeliveryReporter["report"]>();

  constructor(private readonly deliveryReporter: BufferedHostEventDeliveryReporter) {}

  subscribeDeliveryFailures(
    listener: BufferedHostEventDeliveryReporter["report"],
  ): HostEventUnsubscribe {
    this.failureListeners.add(listener);
    return () => {
      this.failureListeners.delete(listener);
    };
  }

  private reportDeliveryFailure(failure: { channel: HostEventChannel; cause: unknown }): void {
    for (const listener of this.failureListeners) listener(failure);
    this.deliveryReporter.report(failure);
  }

  publish(envelope: HostEventEnvelope): void {
    this.eventStream.emit(envelope, (cause) =>
      this.reportDeliveryFailure({ channel: envelope.channel, cause }),
    );
    deliverToListeners(this.listenersByChannel.get(envelope.channel), envelope, (cause) =>
      this.reportDeliveryFailure({ channel: envelope.channel, cause }),
    );
  }

  subscribe(channel: string, listener: HostEventListener): HostEventUnsubscribe {
    const hostChannel = this.requireChannel(channel);
    const listeners = this.listenersByChannel.get(hostChannel) ?? new Set<HostEventListener>();
    listeners.add(listener);
    this.listenersByChannel.set(hostChannel, listeners);

    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.listenersByChannel.delete(hostChannel);
      }
    };
  }

  stream(): BufferedHostEventStream {
    return this.eventStream;
  }

  private requireChannel(channel: string): HostEventChannel {
    try {
      return parseHostEventChannel(channel);
    } catch (cause) {
      throw new WebResourceError({
        resource: "host-event-channel",
        operation: "host-event-bus.require-channel",
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
        details: { channel },
      });
    }
  }
}
