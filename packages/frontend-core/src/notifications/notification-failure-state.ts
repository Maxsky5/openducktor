import type { NotificationDispatchFailure } from "./notification-policy";

export type NotificationFailureState = {
  coordination: NotificationDispatchFailure | null;
  os: NotificationDispatchFailure | null;
  sound: NotificationDispatchFailure | null;
};

export const createNotificationFailureState = (): NotificationFailureState => ({
  coordination: null,
  os: null,
  sound: null,
});

export const recordNotificationFailure = (
  state: NotificationFailureState,
  failure: NotificationDispatchFailure,
): NotificationFailureState => {
  const { channel } = failure;
  if (channel === "in_app") return state;
  const current = state[channel];
  // A new OS status replaces the old one. Every other failure stays until its channel recovers.
  if (current && (channel !== "os" || current.osStatus === failure.osStatus)) return state;
  return { ...state, [channel]: failure };
};

export const clearNotificationFailure = (
  state: NotificationFailureState,
  channel: keyof NotificationFailureState,
): NotificationFailureState => (state[channel] ? { ...state, [channel]: null } : state);

export const selectNotificationFailure = (
  state: NotificationFailureState,
): NotificationDispatchFailure | null => {
  const osError = state.os?.osStatus === "denied" ? null : state.os;
  return state.coordination ?? osError ?? state.sound ?? state.os;
};
