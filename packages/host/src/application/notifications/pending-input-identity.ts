export const pendingInputIdentity = (entry: {
  requestId: string;
  requestInstanceId?: string | undefined;
}): string => entry.requestInstanceId ?? entry.requestId;

export const pendingRequestsByIdentity = <Request extends { requestId: string }>(
  requests: Request[],
) => new Map(requests.map((request) => [pendingInputIdentity(request), request]));
