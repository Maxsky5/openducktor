import { expect, test } from "bun:test";
import { Effect } from "effect";
import { workflowLaunchRequestSchema } from "@openducktor/contracts";
import { rebindLaunch } from "../../application/transfers/transfer-admission";
import { transferIntent } from "./transfer-command";

test("a held workflow fork rewrites the validated command only when its profile can move", async () => {
  const move = { sourceRunnerId: crypto.randomUUID(), targetRunnerId: crypto.randomUUID() };
  const request = workflowLaunchRequestSchema.parse({
    runnerId: move.sourceRunnerId,
    taskId: "a",
    workspaceId: "workspace",
    policy: {
      kind: "manual",
      actionId: "build_implementation_start",
      decision: {
        startMode: "fork",
        sourceSession: {
          runtimeKind: "opencode",
          runtimeProfileId: "local",
          workingDirectory: "/source",
          externalSessionId: "parent",
        },
        selectedModel: { runtimeKind: "opencode", providerId: "provider", modelId: "model" },
      },
    },
    instruction: {
      kind: "message",
      parts: [{ kind: "text", text: "Keep /source in this message." }],
    },
  });
  const original = structuredClone(request);
  const intent = await Effect.runPromise(transferIntent("agent_session_workflow_launch", request));
  if (intent?.kind !== "launch") throw new Error("Expected a workflow launch.");
  const rebind = (selectedId: string | null) =>
    Effect.runPromise(
      Effect.flatMap(intent.read, (launch) =>
        rebindLaunch(
          {
            workingDirectory: "/target",
            choices: [
              {
                kind: "opencode",
                sourceProfileId: "local",
                sourceName: "Local",
                selectedId,
                usable: [],
              },
            ],
          },
          { move, files: new Map(), refs: [] },
          "/source",
          "attempt",
          launch,
        ),
      ),
    );
  await expect(rebind(null)).rejects.toThrow("local");
  expect(request).toEqual(original);
  await rebind("remote");
  expect(workflowLaunchRequestSchema.parse(request)).toMatchObject({
    runnerId: move.targetRunnerId,
    policy: {
      decision: {
        sourceSession: { runtimeProfileId: "remote", workingDirectory: "/target" },
        selectedModel: { runtimeProfileId: "remote" },
      },
    },
    instruction: original.instruction,
  });
});
