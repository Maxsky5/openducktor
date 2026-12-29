export type AgentSessionRequestState<Value> = Record<string, Record<string, Value>>;

export const setAgentSessionRequestValue = <Value>(
  source: AgentSessionRequestState<Value>,
  sessionKey: string,
  requestId: string,
  value: Value,
) =>
  ({
    ...source,
    [sessionKey]: {
      ...source[sessionKey],
      [requestId]: value,
    },
  }) satisfies AgentSessionRequestState<Value>;

export const removeAgentSessionRequestValue = <Value>(
  source: AgentSessionRequestState<Value>,
  sessionKey: string,
  requestId: string,
) => {
  const sessionRequests = source[sessionKey];
  if (!sessionRequests || !(requestId in sessionRequests)) {
    return source satisfies AgentSessionRequestState<Value>;
  }

  const nextSessionRequests = { ...sessionRequests };
  delete nextSessionRequests[requestId];
  const next = { ...source };
  if (Object.keys(nextSessionRequests).length === 0) {
    delete next[sessionKey];
  } else {
    next[sessionKey] = nextSessionRequests;
  }
  return next satisfies AgentSessionRequestState<Value>;
};

export const selectPendingAgentSessionRequestValues = <Value>(
  source: AgentSessionRequestState<Value>,
  sessionKey: string,
  pendingRequestIds: readonly string[],
): Record<string, Value> => {
  const pending = new Set(pendingRequestIds);
  return Object.fromEntries(
    Object.entries(source[sessionKey] ?? {}).filter(([requestId]) => pending.has(requestId)),
  );
};
