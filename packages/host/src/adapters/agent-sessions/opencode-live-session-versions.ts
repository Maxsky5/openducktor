import { liveSessionRefKey } from "./live-session-ref";
import type { AgentSessionLiveRef } from "@openducktor/contracts";

/** The session versions when a runtime read starts. */
export type OpenCodeSessionReadStart = {
  readonly snapshots: ReadonlyMap<string, number>;
  readonly statuses: ReadonlyMap<string, number>;
  readonly releases: ReadonlyMap<string, number>;
  readonly commands: ReadonlyMap<string, number>;
};

/**
 * What a runtime read can still change for one session:
 * - `session`: no update arrived during the read, so the read replaces the session.
 * - `status`: only context, title, or pending input changed, so the read sets only the status.
 * - `none`: a live status event or another read confirmed the status during the read.
 */
export type OpenCodeReadScope = "session" | "status" | "none";

export class OpenCodeSessionVersions {
  private readonly snapshots = new Map<string, number>();
  private readonly statuses = new Map<string, number>();
  private readonly releases = new Map<string, number>();
  private readonly commands = new Map<string, number>();

  snapshotChanged(ref: AgentSessionLiveRef): void {
    increment(this.snapshots, liveSessionRefKey(ref));
  }

  /** Counts each update that confirms the status, also when the snapshot stays equal. */
  statusConfirmed(ref: AgentSessionLiveRef): void {
    increment(this.statuses, liveSessionRefKey(ref));
  }

  /**
   * A removed session makes every read in progress outdated for that session. A live removal, such
   * as a release, also counts for the later turns of a refresh: OpenCode still lists the child.
   */
  removed(ref: AgentSessionLiveRef, live: boolean): void {
    increment(this.snapshots, liveSessionRefKey(ref));
    increment(this.statuses, liveSessionRefKey(ref));
    if (live) increment(this.releases, liveSessionRefKey(ref));
  }

  /** Counts each change by a call of the host, such as a start, a rename, or a context load. */
  commanded(ref: AgentSessionLiveRef): void {
    increment(this.commands, liveSessionRefKey(ref));
  }

  readStart(): OpenCodeSessionReadStart {
    return {
      snapshots: new Map(this.snapshots),
      statuses: new Map(this.statuses),
      releases: new Map(this.releases),
      commands: new Map(this.commands),
    };
  }

  /**
   * `start` comes after the signals from before the read, so it can come after the begin of the
   * read. A command between the request of the read and `start` can then be newer than the read.
   */
  readScope(
    ref: AgentSessionLiveRef,
    start: OpenCodeSessionReadStart,
    refreshStart = start,
    requested = start,
  ): OpenCodeReadScope {
    const key = liveSessionRefKey(ref);
    if (
      changedSince(start.statuses, this.statuses, key) ||
      changedSince(refreshStart.releases, this.releases, key) ||
      changedSince(requested.commands, start.commands, key)
    ) {
      return "none";
    }
    return changedSince(start.snapshots, this.snapshots, key) ? "status" : "session";
  }
}

const increment = (versions: Map<string, number>, key: string): void => {
  versions.set(key, (versions.get(key) ?? 0) + 1);
};

const changedSince = (
  start: ReadonlyMap<string, number>,
  current: ReadonlyMap<string, number>,
  key: string,
): boolean => (start.get(key) ?? 0) !== (current.get(key) ?? 0);
