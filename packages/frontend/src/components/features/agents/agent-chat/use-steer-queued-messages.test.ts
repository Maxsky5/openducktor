import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { AgentChatMessageQueueAction } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import { queueModel, steeredIds, patchModel } from "./agent-chat-composer-test-helpers";
import type { AgentChatComposerModel } from "./agent-chat.types";
import { composerStateOf } from "./composer-state";
import { useSteerQueuedMessages } from "./use-steer-queued-messages";

const renderSteer = () => {
  const steer = renderHook(() => useSteerQueuedMessages()).result.current;
  return (model: AgentChatComposerModel): void =>
    steer({ ...composerStateOf(model), displayedSessionKey: model.displayedSessionKey });
};

/** Steers at once, except the steer of `submissionId`, which waits for `release`. */
const gatedOnAction = (submissionId: string) => {
  let release = (): void => {};
  const onAction = mock(
    (action: AgentChatMessageQueueAction) =>
      new Promise<void>((resolve) => {
        if (action.kind === "steer" && action.submissionId === submissionId) release = resolve;
        else resolve();
      }),
  );
  return { onAction, release: () => release() };
};

describe("useSteerQueuedMessages", () => {
  let failure: ReturnType<typeof spyOn<typeof toast, "error">>;
  beforeEach(() => {
    failure = spyOn(toast, "error").mockImplementation(() => "failure");
  });
  afterEach(() => {
    failure.mockRestore();
  });

  test("steers one queued message at a time in queue order", async () => {
    const { onAction, release } = gatedOnAction("submission-a");
    const steer = renderSteer();
    steer(queueModel(["a", "b", "c"], onAction));
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(1));
    release();
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(3));
    expect(steeredIds(onAction)).toEqual(["submission-a", "submission-b", "submission-c"]);
    expect(failure).not.toHaveBeenCalled();
  });

  test("starts no second run in a chat while its run waits, and starts one after it ends", async () => {
    const { onAction, release } = gatedOnAction("submission-a");
    const steer = renderSteer();
    const model = queueModel(["a"], onAction);
    steer(model);
    steer(model);
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(1));
    release();
    await waitFor(() => expect(steeredIds(onAction)).toEqual(["submission-a"]));
    steer(model);
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(2));
  });

  test("runs the queues of two chats at the same time", async () => {
    const first = gatedOnAction("submission-a");
    const second = mock(async (_action: AgentChatMessageQueueAction) => {});
    const steer = renderSteer();
    steer(queueModel(["a"], first.onAction));
    steer(patchModel(queueModel(["x"], second), { displayedSessionKey: "session-2" }));
    await waitFor(() => expect(steeredIds(second)).toEqual(["submission-x"]));
    first.release();
  });

  test("stops at a queued message that is not waiting, so the order stays", async () => {
    const onAction = mock(async (_action: AgentChatMessageQueueAction) => {});
    const model = queueModel(["a", "b", "c"], onAction);
    const queue = model.delivery.messageQueue?.queue;
    if (!queue) throw new Error("Expected a message queue");
    queue.entries = queue.entries.map((entry) =>
      entry.submissionId === "submission-b" ? { ...entry, state: "acceptance_unknown" } : entry,
    );
    renderSteer()(model);
    await waitFor(() =>
      expect(failure).toHaveBeenCalledWith("Cannot steer this message", {
        description:
          "Check the conversation for the message with unknown delivery, and dismiss it first.",
      }),
    );
    expect(steeredIds(onAction)).toEqual(["submission-a"]);
  });

  test("reports why the session cannot steer", () => {
    const onAction = mock(async () => {});
    renderSteer()(
      patchModel(queueModel(["a"], onAction), {
        delivery: { steerBlockedReason: "OpenCode 1.0.0 cannot steer running work." },
      }),
    );
    expect(failure).toHaveBeenCalledWith("Cannot steer this message", {
      description: "OpenCode 1.0.0 cannot steer running work.",
    });
    expect(onAction).not.toHaveBeenCalled();
  });

  test("keeps the state of the first chat while another chat steers", async () => {
    const { onAction, release } = gatedOnAction("submission-a");
    const blockedOnAction = mock(async () => {});
    const steer = renderSteer();
    steer(queueModel(["a", "b"], onAction));
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(1));
    // The second chat cannot steer. Its state must not stop the run of the first chat.
    steer(
      patchModel(queueModel(["x"], blockedOnAction), {
        displayedSessionKey: "session-2",
        delivery: { steerBlockedReason: "OpenCode 1.0.0 cannot steer running work." },
      }),
    );
    release();
    await waitFor(() => expect(steeredIds(onAction)).toEqual(["submission-a", "submission-b"]));
    expect(blockedOnAction).not.toHaveBeenCalled();
  });

  test("steers nothing without a running turn", () => {
    const onAction = mock(async () => {});
    renderSteer()(
      patchModel(queueModel(["a", "b"], onAction), { activity: { isSessionWorking: false } }),
    );
    expect(onAction).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
  });

  test("reports a failed steer, stops the run, and lets the chat steer again", async () => {
    const onAction = mock(async (action: AgentChatMessageQueueAction) => {
      if (action.kind === "steer" && action.submissionId === "submission-a") {
        throw new Error("The runtime refused the message.");
      }
    });
    const steer = renderSteer();
    const model = queueModel(["a", "b"], onAction);
    steer(model);
    await waitFor(() =>
      expect(failure).toHaveBeenCalledWith("Queued message action failed", {
        description: "The runtime refused the message.",
      }),
    );
    expect(steeredIds(onAction)).toEqual(["submission-a"]);
    steer(model);
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(2));
  });
});
