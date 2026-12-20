import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import { unbatchedPublications } from "../../test-support/live-publication-test-double";
import { describe, expect, test } from "bun:test";
import type { AgentSessionLiveEnvelope, AgentSessionScope } from "@openducktor/contracts";
import { Cause, Effect, Exit } from "effect";
import { createLiveSessionAdapterRegistry } from "../../adapters/agent-sessions/live-session-adapter-registry";
import { createTestOpenCodeLiveSessionAdapterPreparer as createOpenCodeLiveSessionAdapterPreparer } from "../../adapters/agent-sessions/opencode-live-session-adapter.test-support";
import {
  createRuntimeHarness,
  runtime,
  ref,
  ignoreObservationLoss,
} from "../../adapters/agent-sessions/opencode-live-session-adapter.test-support";
import { createTestRuntimeAdmissionGate } from "../../test-support/runtime-admission-test-gate";
import { createAgentSessionLiveStateService } from "./agent-session-live-state-service";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createInMemoryProcessStartAdmission } from "../../test-support/in-memory-process-start-admission";

describe("live runtime registration lifecycle", () => {
  test.each([
    { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
    { kind: "repository", workspaceId: "repo" },
  ] satisfies AgentSessionScope[])(
    "releases a runtime during a $kind control without blocking other repositories",
    async (sessionScope) => {
      const nativeEntered = Promise.withResolvers<void>();
      const nativeFinish = Promise.withResolvers<void>();
      const detached = Promise.withResolvers<void>();
      const registry = createLiveSessionAdapterRegistry();
      const events: AgentSessionLiveEnvelope[] = [];
      const runtimeAdmission = createTestRuntimeAdmissionGate();
      runtimeAdmission.open(runtime.kind);
      const service = createAgentSessionLiveStateService({
        readModelPreferences: (_, id) => Effect.succeed({ name: id }),
        processStartAdmission: createInMemoryProcessStartAdmission(),
        batchPublications: unbatchedPublications,
        runtimeAdmission,
        adapterRegistry: {
          ...registry,
          remove: (id) =>
            registry.remove(id).pipe(Effect.tap(() => Effect.sync(() => detached.resolve()))),
        },
        faultLog: () => Effect.void,
        publish: (event) => {
          events.push(event);
        },
      });
      const native = createRuntimeHarness();
      const prepared = await Effect.runPromise(
        createOpenCodeLiveSessionAdapterPreparer({
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          liveSessionLifecycle: service,
          prepareRuntime: async (input) => {
            const preparedNative = await native.prepareRuntime(input);
            return {
              ...preparedNative,
              connection: {
                ...preparedNative.connection,
                resumeSession: async (request) => {
                  nativeEntered.resolve();
                  await nativeFinish.promise;
                  return preparedNative.connection.resumeSession(request);
                },
              },
            };
          },
        })(runtime, ignoreObservationLoss),
      );
      await Effect.runPromise(service.registerRuntimeAdapter(prepared.adapter));
      const resumed = Effect.runPromiseExit(
        service.resumeSession({ resumeMode: "reattach", ...ref, sessionScope }),
      );
      await nativeEntered.promise;
      const released = Effect.runPromiseExit(service.releaseRuntime(runtime.runtimeId));
      await detached.promise;
      try {
        expect(
          await Effect.runPromise(
            service.list({ runnerId: TEST_RUNNER_ID, workspaceId: "other-workspace" }),
          ),
        ).toEqual([]);
      } finally {
        nativeFinish.resolve();
      }
      const [resumeExit, releaseExit] = await Promise.all([resumed, released]);
      expect(Exit.isFailure(resumeExit)).toBe(true);
      if (Exit.isFailure(resumeExit)) expect(Cause.pretty(resumeExit.cause)).toContain("released");
      expect(Exit.isSuccess(releaseExit)).toBe(true);
      expect(
        await Effect.runPromise(
          service.list({ runnerId: ref.runnerId, workspaceId: ref.workspaceId }),
        ),
      ).toEqual([]);
      expect(native.releaseCalls).toHaveLength(1);
      const eventCount = events.length;
      await Effect.runPromise(
        prepared.adapter.binding.runMutation(
          Effect.succeed({
            value: undefined,
            changes: [
              {
                type: "fault",
                runnerId: ref.runnerId,
                workspaceId: ref.workspaceId,
                message: "late native event",
              },
            ],
          }),
        ),
      );
      expect(events).toHaveLength(eventCount);
      const copiedLease = { ...prepared.adapter.binding };
      await Effect.runPromise(
        copiedLease.runMutation(
          Effect.succeed({
            value: undefined,
            changes: [
              {
                type: "fault",
                runnerId: ref.runnerId,
                workspaceId: ref.workspaceId,
                message: "copied late callback",
              },
            ],
          }),
        ),
      );
      expect(events).toHaveLength(eventCount);
      const preparedLease = service.createRuntimeRegistration(prepared.adapter.binding);
      await Effect.runPromise(
        preparedLease.runMutation(
          Effect.succeed({
            value: undefined,
            changes: [
              {
                type: "fault",
                runnerId: ref.runnerId,
                workspaceId: ref.workspaceId,
                message: "not registered",
              },
            ],
          }),
        ),
      );
      expect(events).toHaveLength(eventCount);
    },
    1000,
  );
});
