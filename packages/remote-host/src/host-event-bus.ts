import {
  encodeHostChannelFrame,
  type HostEventChannel,
  type HostEventEnvelope,
  hostEventStreamEventName,
} from "@openducktor/contracts";
import {
  createHostEventBus,
  type HostEventBusPort,
  type HostEventUnsubscribe,
} from "@openducktor/host";

import { isNoProjectEvent } from "./no-project-projection";

/** A host event, retained as the host channel frame that every channel sends. */
export type BufferedHostEvent = {
  id: number;
  frame: Uint8Array;
  eventName: string;
  /** True for an event of No project, which a client without its capability cannot show. */
  noProject: boolean;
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
      noProject: isNoProjectEvent(envelope),
    };
    this.retain(event);
    // oxlint-disable-next-line unicorn/no-useless-spread -- listeners can unsubscribe during delivery
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (cause) {
        reportDeliveryFailure(cause);
      }
    }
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

/** The event bus of the host, which also retains its events for the reconnect of a channel. */
export class BufferedHostEventBus implements HostEventBusPort {
  readonly subscribe: HostEventBusPort["subscribe"];
  private readonly eventStream = new BufferedHostEventStream();
  private readonly bus: HostEventBusPort;

  constructor(private readonly deliveryReporter: BufferedHostEventDeliveryReporter) {
    this.bus = createHostEventBus(deliveryReporter);
    this.subscribe = this.bus.subscribe;
  }

  publish(envelope: HostEventEnvelope): void {
    this.eventStream.emit(envelope, (cause) =>
      this.deliveryReporter.report({ channel: envelope.channel, cause }),
    );
    this.bus.publish(envelope);
  }

  stream(): BufferedHostEventStream {
    return this.eventStream;
  }
}
