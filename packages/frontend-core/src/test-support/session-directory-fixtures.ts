import {
  formatSessionId,
  formatSessionLink,
  type SessionAddress,
  type SessionDirectoryEntry,
  type SessionDirectoryListInput,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import type { ClientConnection } from "../connection/client-connection";
import { TEST_RUNNER_ID } from "./runner-fixture";
import { createWorkspaceRecordFixture } from "./shared-test-fixtures";
import { createTestClientConnection, createTestHostConnection } from "./test-client-connection";

/** A directory entry of an address, as the host gives it. */
export const sessionEntryFixture = (
  address: SessionAddress,
  displayName: string,
): SessionDirectoryEntry => ({
  sessionId: formatSessionId(address),
  link: formatSessionLink(address),
  address,
  workspaceName: "Workspace",
  displayName,
  kind: address.kind,
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "opencode",
  externalSessionId: "ses-1",
  workingDirectory: "/repo",
  status: "idle",
  lastActivityAt: "2026-12-01T00:00:00.000Z",
  archived: false,
});

/**
 * A connection whose host directory answers `sessionIds` reads from `entries`, and records each
 * request. `fail` makes every read fail with that message.
 */
export const sessionDirectoryConnectionFixture = (
  entries: readonly SessionDirectoryEntry[],
  fail: string | null = null,
) => {
  const requests: SessionDirectoryListInput[] = [];
  const connection = createTestClientConnection({
    client: {
      sessionDirectoryList: async (input) => {
        requests.push(input);
        if (fail !== null) throw new Error(fail);
        const wanted = new Set(input.sessionIds);
        const found = entries.filter((entry) => wanted.has(entry.sessionId));
        const matches = Object.fromEntries(found.map(({ sessionId }) => [sessionId, sessionId]));
        return { entries: found, nextCursor: null, total: found.length, matches };
      },
    },
  });
  return { queryClient: connection.queryClient, requests };
};

/**
 * A connection whose host has the workspace `workspaceId` and a directory that answers every
 * `sessionIds` read from `entries`, as a transcript reads the sessions that its chips name. `client`
 * adds other host answers, such as the branch of a session folder.
 */
export const sessionDirectoryWorkspaceConnection = (
  workspaceId: string,
  entries: readonly SessionDirectoryEntry[],
  client: Partial<HostClient> = {},
): ClientConnection =>
  createTestClientConnection({
    host: createTestHostConnection({
      hasCapability: () => true,
      client: {
        ...client,
        workspaceList: async () => [createWorkspaceRecordFixture({ workspaceId })],
        sessionDirectoryList: async ({ sessionIds = [] }) => {
          const wanted = new Set(sessionIds);
          const found = entries.filter((entry) => wanted.has(entry.sessionId));
          const matches = Object.fromEntries(found.map(({ sessionId }) => [sessionId, sessionId]));
          return { entries: found, nextCursor: null, total: found.length, matches };
        },
      },
    }),
  });
