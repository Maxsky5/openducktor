import { pendingInputIdentity } from "@openducktor/core";

export const pendingRequestsByIdentity = <Request extends { requestId: string }>(
  requests: Request[],
) => new Map(requests.map((request) => [pendingInputIdentity(request), request]));
