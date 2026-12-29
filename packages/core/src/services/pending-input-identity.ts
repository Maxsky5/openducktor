/**
 * The identity of a pending approval or question. The host names the request of a notification with
 * it, and a client finds the card of that request by it.
 */
export const pendingInputIdentity = (entry: {
  requestId: string;
  requestInstanceId?: string | undefined;
}): string => entry.requestInstanceId ?? entry.requestId;
