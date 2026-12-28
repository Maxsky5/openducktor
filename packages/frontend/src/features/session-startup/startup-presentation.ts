import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";

export type StartupPresentation = {
  detailsOpen: boolean | undefined;
  settledAutoCollapsed: boolean;
  hasEnteredInline: boolean;
  expandedSteps: Set<string>;
  scrollTop: number;
  /** The saved session details are open. */
  savedSessionOpen: boolean;
  terminalScroll: Map<string, number>;
  terminalFollowBottom: Map<string, boolean>;
  terminalText: Map<string, string>;
  terminalTextScroll: Map<string, number>;
};

const presentations = new WeakMap<ClientConnection, Map<string, StartupPresentation>>();

export const startupPresentation = (
  connection: ClientConnection,
  attemptId: string,
): StartupPresentation => {
  let attempts = presentations.get(connection);
  if (!attempts) {
    attempts = new Map();
    presentations.set(connection, attempts);
  }
  let presentation = attempts.get(attemptId);
  if (!presentation) {
    presentation = {
      detailsOpen: undefined,
      settledAutoCollapsed: false,
      hasEnteredInline: false,
      expandedSteps: new Set(),
      scrollTop: 0,
      savedSessionOpen: false,
      terminalScroll: new Map(),
      terminalFollowBottom: new Map(),
      terminalText: new Map(),
      terminalTextScroll: new Map(),
    };
    attempts.set(attemptId, presentation);
  }
  return presentation;
};

export const retainStartupPresentations = (
  connection: ClientConnection,
  attemptIds: ReadonlySet<string>,
): void => {
  const attempts = presentations.get(connection);
  if (!attempts) return;
  for (const id of attempts.keys()) if (!attemptIds.has(id)) attempts.delete(id);
};
