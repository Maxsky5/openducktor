import { Effect } from "effect";
import { agentJsonAnswerNameOf } from "../../../application/runtimes/agent-json-answers";
import type { RuntimeSettingsChangePort } from "../../../application/runtimes/host-runtime-service";
import { HOST_ERRORS, HostInvariantError, toHostOperationError } from "../../../effect/host-errors";
import type { AgentTextGenerationPort } from "../../../ports/agent-text-generation-port";
import type { RunnerPort } from "../../../ports/runner-port";
import { runnerCaller } from "../link-caller";
import { holdOverLink } from "../link-hold";

// The shared runtimes of the runner, for the server. Each method calls one operation of the
// runner, and a failed operation keeps the host error of the runner.

/**
 * The runtime part of a settings save. One `runtimeHost.holdSettingsChange` call holds the
 * reservation of a change for the life of `use`, so the server writes its settings between the
 * check and the apply. The release cancels the call, and a closed link also ends the reservation.
 */
export const createRemoteRuntimeSettingsChanges = (
  runner: RunnerPort,
): RuntimeSettingsChangePort => {
  const invoke = runnerCaller(runner, HOST_ERRORS);
  return {
    preview: (change) => invoke("runtimeHost.previewSettingsChange", { change }),
    withChange: (change, use) =>
      Effect.acquireUseRelease(
        holdOverLink(
          "runner",
          "runtimeHost.holdSettingsChange",
          (held: (changeId: string) => void) =>
            invoke("runtimeHost.holdSettingsChange", { change }, (event) => held(event.changeId)),
        ),
        ({ held: changeId }) =>
          use({
            check: (confirmation) =>
              invoke("runtimeHost.checkSettingsChange", {
                changeId,
                confirmation: confirmation ?? null,
              }).pipe(
                Effect.map((checked) =>
                  checked.type === "accepted"
                    ? {
                        type: "accepted" as const,
                        apply: invoke("runtimeHost.applySettingsChange", { changeId }),
                      }
                    : checked,
                ),
              ),
          }),
        ({ release }) => release,
      ),
  };
};

/**
 * The JSON generations of the runtimes of the runner. A generation sends the name of its answer
 * schema, and the server parses the answer again with that schema.
 */
export const createRemoteTextGeneration = (
  runner: RunnerPort,
): Pick<AgentTextGenerationPort, "generateJson"> => {
  const invoke = runnerCaller(runner, HOST_ERRORS);
  return {
    generateJson: ({ repoPath, answerSchema, ...input }) =>
      Effect.gen(function* () {
        const answer = agentJsonAnswerNameOf(answerSchema);
        if (answer === null)
          return yield* new HostInvariantError({
            invariant: "agent_json_answer_registered",
            message: "The answer schema of this JSON generation has no name in AGENT_JSON_ANSWERS.",
          });
        const generated = yield* invoke("textGeneration.generateJson", {
          input,
          repoPath,
          answer,
        });
        return yield* Effect.try({
          try: () => answerSchema.parse(generated.answer),
          catch: (cause) => toHostOperationError(cause, "textGeneration.generateJson"),
        });
      }),
  };
};
