import { REMOTE_HOST_CHANNEL_PROBE_CAPABILITY } from "@openducktor/contracts";
import type { RemoteHostClient } from "@openducktor/host-client/remote";

export type AppActivity = "foreground" | "background";

/** The device app state. React Native `AppState` gives it; `inactive` counts as foreground. */
export type AppActivitySource = {
  current(): AppActivity;
  subscribe(listener: (activity: AppActivity) => void): () => void;
};

export type DeviceNetwork = {
  /** False only when the device reports no network link. Unknown counts as connected. */
  isConnected: boolean;
  /** The link type, such as `WIFI`, `CELLULAR`, or `VPN`. Null until the first device read. */
  type: string | null;
};

/** The device network state. It reports a link, not internet reachability. */
export type DeviceNetworkSource = {
  current(): DeviceNetwork;
  subscribe(listener: (network: DeviceNetwork) => void): () => void;
  /** Reads the link again and reports a change to the listeners. */
  refresh(): void;
  /** Discards a pending read when this foreground period ends. */
  invalidate(): void;
};

export type LifecycleTarget = {
  remote: Pick<
    RemoteHostClient,
    "setActive" | "retry" | "readState" | "subscribeState" | "confirmEventStream"
  >;
  /** Writes unsaved drafts. It must finish before deactivation aborts requests in flight. */
  saveDrafts(): Promise<void>;
  onDraftSaveFailure(cause: unknown): void;
};

export type LifecycleController = {
  deviceOnline(): boolean;
  subscribeDeviceOnline(listener: (online: boolean) => void): () => void;
  /**
   * True while the client confirms the channel after a pause or restores a lost connection, until
   * the connection connects or fails again. It is also true from the close of the connection in
   * the background. A failure then comes from the background, where Android blocks the network of
   * the app, so it says nothing about the host. Live changes wait during this time.
   */
  resuming(): boolean;
  subscribeResuming(listener: (resuming: boolean) => void): () => void;
  stop(): void;
};

/**
 * How long the app can stay in the background before the connection closes. Android reports the
 * photo picker, the share sheet, and permission dialogs as background, so a short absence keeps the
 * connection and its commands in flight.
 */
export const BACKGROUND_GRACE_MS = 60_000;

/**
 * A background period this long can end the host stream without a close: Android freezes a
 * background app after about 10 seconds, and a network path can drop an idle flow, as a VPN or a
 * Wi-Fi power save does. So a return after it checks the stream.
 */
const LEGACY_STREAM_CHECK_PAUSE_MS = 5_000;
const LONG_PAUSE_MS = 10_000;

/**
 * How long after a return a failed attempt still shows as Reconnecting. A VPN or a Wi-Fi radio can
 * need a few seconds after unlock, so the first attempts can fail before the path is up. A
 * permanent failure shows at once.
 */
export const RESUME_GRACE_MS = 5_000;

type BackgroundPeriod = {
  since: number;
  /** True when the device lost its link or changed link type during the period. */
  linkChanged: boolean;
  /** True after the connection dropped or the grace period and draft save ended. */
  expired: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};

/** Keeps device signals and draft lifetime here. The remote client owns transport retries. */
export const startLifecycleController = (
  activitySource: AppActivitySource,
  networkSource: DeviceNetworkSource,
  target: LifecycleTarget,
  backgroundGraceMs: number,
): LifecycleController => {
  let activity = activitySource.current();
  let network = networkSource.current();
  let stopped = false;
  let background: BackgroundPeriod | null =
    activity === "background"
      ? { since: Date.now(), linkChanged: false, expired: true, timer: null }
      : null;
  if (background) networkSource.invalidate();
  const onlineListeners = new Set<(online: boolean) => void>();
  const resumingListeners = new Set<(resuming: boolean) => void>();
  let resuming = false;
  let resumedAt = 0;
  let resumeTimer: ReturnType<typeof setTimeout> | null = null;
  const setResuming = (next: boolean) => {
    if (resumeTimer) clearTimeout(resumeTimer);
    resumeTimer = null;
    if (next) resumedAt = Date.now();
    if (next === resuming) return;
    resuming = next;
    for (const listener of resumingListeners) listener(next);
  };

  const shouldBeActive = () => network.isConnected && (background === null || !background.expired);
  let active = shouldBeActive();
  target.remote.setActive(active);

  // The connection state and the connection phase show a failed restart.
  const restart = () => void target.remote.retry().catch(() => {});

  let checking: AbortController | null = null;
  const wake = (pausedMs: number, linkChanged: boolean) => {
    checking?.abort();
    checking = null;
    const { status, generation, capabilities } = target.remote.readState();
    if (status === "failed") return;
    if (status === "connecting" || status === "synchronizing") {
      // A brief trip to a picker must not cancel an admission or an ongoing replay.
      if (pausedMs < LONG_PAUSE_MS && !linkChanged) return;
    }
    const canProbe = capabilities?.includes(REMOTE_HOST_CHANNEL_PROBE_CAPABILITY);
    if (
      status !== "connected" ||
      (pausedMs > 0 && pausedMs >= backgroundGraceMs) ||
      (linkChanged && !canProbe)
    ) {
      setResuming(true);
      restart();
      return;
    }
    if (!canProbe && pausedMs < LEGACY_STREAM_CHECK_PAUSE_MS) return;
    // Only the correlated check is short enough to hold actions during a healthy return.
    if (canProbe) setResuming(true);
    const check = new AbortController();
    checking = check;
    void target.remote.confirmEventStream(check.signal).then((alive) => {
      if (checking !== check) return;
      checking = null;
      if (stopped || background || !active) return;
      const current = target.remote.readState();
      if (current.generation !== generation || current.status !== "connected") return;
      if (alive) setResuming(false);
      else {
        setResuming(true);
        restart();
      }
    });
  };

  const apply = () => {
    const next = shouldBeActive();
    if (next === active) return;
    active = next;
    target.remote.setActive(next);
  };

  const expireBackground = () => {
    if (stopped || !background || background.expired) return;
    if (background.timer) clearTimeout(background.timer);
    background.expired = true;
    apply();
    if (target.remote.readState().status !== "failed") setResuming(true);
  };

  // A dropped connection has already aborted its work. Save the reconnect attempts and the
  // read timeout for the foreground, when Android lets the app use the network again.
  const pauseDisconnected = () => {
    if (target.remote.readState().status === "disconnected") expireBackground();
  };

  const enterBackground = () => {
    networkSource.invalidate();
    checking?.abort();
    checking = null;
    // Drafts are written at once, because the system can suspend or end the app at any time.
    const save = target.saveDrafts().catch((cause) => target.onDraftSaveFailure(cause));
    const period: BackgroundPeriod = {
      since: Date.now(),
      linkChanged: false,
      expired: false,
      timer: null,
    };
    background = period;
    period.timer = setTimeout(() => {
      period.timer = null;
      // Deactivation aborts requests in flight, such as the attachment uploads of the draft save.
      void save.finally(() => {
        if (background === period) expireBackground();
      });
    }, backgroundGraceMs);
    pauseDisconnected();
  };

  const enterForeground = () => {
    const period = background;
    background = null;
    if (!period) return;
    const pausedMs = Date.now() - period.since;
    const { status } = target.remote.readState();
    if (status !== "connected" && status !== "failed") setResuming(true);
    // Android blocks the network of an app in the background, and the device source reads the
    // block as no link. The end of the block comes with no network event, so the app reads the
    // link again when it returns.
    networkSource.refresh();
    if (period.timer) clearTimeout(period.timer);
    const wasActive = active;
    apply();
    if (!wasActive || !active) return;
    wake(pausedMs, period.linkChanged);
  };

  const stopState = target.remote.subscribeState((state) => {
    if (background && state.status === "disconnected") {
      // Finish delivering this state before setActive(false) publishes idle.
      queueMicrotask(pauseDisconnected);
    }
    if (stopped || !resuming) return;
    if (state.status !== "connected") {
      checking?.abort();
      checking = null;
    }
    if ((state.status === "connected" && !checking) || state.status === "failed") {
      setResuming(false);
      return;
    }
    // A previous probe failed on the old link. Let the active attempt report its own
    // outcome, even if the device needs more than the grace period to route traffic.
    if (state.status === "connecting" || state.status === "synchronizing") {
      if (resumeTimer) clearTimeout(resumeTimer);
      resumeTimer = null;
      return;
    }
    if (state.failure === undefined || resumeTimer) return;
    // A failure within the grace shows as Reconnecting while the next attempts run.
    const left = RESUME_GRACE_MS - (Date.now() - resumedAt);
    if (left <= 0) {
      setResuming(false);
      return;
    }
    resumeTimer = setTimeout(() => setResuming(false), left);
  });

  const stopActivity = activitySource.subscribe((next) => {
    if (stopped || next === activity) return;
    activity = next;
    if (next === "background") enterBackground();
    else enterForeground();
  });

  const stopNetwork = networkSource.subscribe((next) => {
    if (stopped) return;
    const previous = network;
    network = next;
    if (previous.isConnected !== next.isConnected) {
      for (const listener of onlineListeners) listener(next.isConnected);
    }
    // The return to the foreground applies the link state of the background period. A link that
    // dropped or changed meanwhile can leave the old stream silent, even when it comes back.
    if (background) {
      if (!next.isConnected || (previous.type !== null && previous.type !== next.type))
        background.linkChanged = true;
      return;
    }
    const wasActive = active;
    apply();
    // The first read identifies the link. A later change may leave the socket half open.
    if (wasActive && active && previous.type !== null && previous.type !== next.type) wake(0, true);
  });

  return {
    deviceOnline: () => network.isConnected,
    resuming: () => resuming,
    subscribeResuming(listener) {
      resumingListeners.add(listener);
      return () => {
        resumingListeners.delete(listener);
      };
    },
    subscribeDeviceOnline(listener) {
      onlineListeners.add(listener);
      return () => {
        onlineListeners.delete(listener);
      };
    },
    stop() {
      stopped = true;
      checking?.abort();
      if (background?.timer) clearTimeout(background.timer);
      if (resumeTimer) clearTimeout(resumeTimer);
      stopActivity();
      stopNetwork();
      stopState();
      onlineListeners.clear();
      resumingListeners.clear();
    },
  };
};
