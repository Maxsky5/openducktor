import {
  hostEventEnvelopeSchema,
  parseHostEventChannel,
  parseHostEventEnvelope,
} from "./host-event-schemas";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

describe("host event contracts", () => {
  test("parses redacted Azure DevOps connection updates", () => {
    expect(
      parseHostEventEnvelope({
        channel: "openducktor://azure-devops-connection-updated",
        payload: {
          workspaceId: "workspace-1",
          providerId: "azure_devops",
          configurationFingerprint: "workspace-1\n/repo\nazure_devops\nrepository-key",
          attemptId: "8f7c9548-59a8-4f0e-a788-370a060d3f4f",
          state: { status: "connected", account: "dev@example.test" },
        },
      }),
    ).toEqual({
      channel: "openducktor://azure-devops-connection-updated",
      payload: {
        workspaceId: "workspace-1",
        providerId: "azure_devops",
        configurationFingerprint: "workspace-1\n/repo\nazure_devops\nrepository-key",
        attemptId: "8f7c9548-59a8-4f0e-a788-370a060d3f4f",
        state: { status: "connected", account: "dev@example.test" },
      },
    });
  });
  test("parses each channel payload through its envelope branch", () => {
    const envelope = parseHostEventEnvelope({
      channel: "openducktor://agent-session-live-event",
      payload: {
        type: "snapshot",
        messageQueues: [],
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        sessions: [],
      },
    });

    expect(envelope).toEqual({
      channel: "openducktor://agent-session-live-event",
      payload: {
        type: "snapshot",
        messageQueues: [],
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        sessions: [],
      },
    });
    expect(
      hostEventEnvelopeSchema.safeParse({
        channel: "openducktor://workspace-session-updated",
        payload: { workspaceId: "repo" },
      }).success,
    ).toBe(false);
  });

  test("preserves channel and envelope validation messages", () => {
    expect(() => parseHostEventChannel("openducktor://missing-event")).toThrow(
      "Unknown OpenDucktor host event channel: openducktor://missing-event",
    );
    expect(() =>
      parseHostEventEnvelope(JSON.parse('{"channel":"openducktor://missing-event","payload":{}}')),
    ).toThrow("Invalid OpenDucktor host event envelope.");
  });
});
