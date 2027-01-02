import "../test-support/dom-environment";
import { expect, mock, onTestFinished, test } from "bun:test";
import type {
  ModelRef,
  ModelSettings,
  ModelSettingsEdit,
  ModelSettingsUpdateInput,
} from "@openducktor/contracts";
import { applyModelSettingsEdit, EMPTY_MODEL_SETTINGS, modelChoiceReader } from "@openducktor/core";
import type { HostClient } from "@openducktor/host-client";
import { useIsMutating } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../connection/client-connection-react";
import { createHookHarness } from "../test-support/react-hook-harness";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { useModelSettings } from "./use-model-settings";
import { useModelSettingsEdits } from "./use-model-settings-edits";

const opus = { runtimeKind: "claude", providerId: "claude", modelId: "opus" } as const;
const haiku = { ...opus, modelId: "haiku" } as const;
const turnOff = (model: ModelRef): ModelSettingsEdit => ({
  type: "choices",
  runnerId: null,
  models: [model],
  enabled: false,
});
const isOn = (settings: ModelSettings | null, model: ModelRef) =>
  modelChoiceReader(settings ?? EMPTY_MODEL_SETTINGS, null)(model).enabled;

const usePage = () => {
  const { actions, ...edits } = useModelSettingsEdits();
  return { ...useModelSettings(), ...edits, ...actions, isSaving: useIsMutating() > 0 };
};

/** Opens the page on one connection. Each call is a new visit of the user. */
const openPage = (client: Partial<HostClient>) => {
  const connection = createTestClientConnection({ client });
  onTestFinished(() => connection.dispose());
  return () =>
    createHookHarness(usePage, undefined, {
      wrapper: ({ children }: PropsWithChildren) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    });
};

test("each click shows at once, saves in order, and every failed one goes back with a retry", async () => {
  let saved = EMPTY_MODEL_SETTINGS;
  const first = Promise.withResolvers<void>();
  const save = mock(async ({ edit }: ModelSettingsUpdateInput) => {
    const call = save.mock.calls.length;
    if (call === 1) await first.promise;
    if (call === 2 || call === 3) throw new Error(`The host is busy (${call}).`);
    saved = applyModelSettingsEdit(saved, edit);
    return { status: "saved", settings: saved } as const;
  });
  const harness = openPage({ modelSettingsRead: async () => saved, modelSettingsUpdate: save })();
  const models = [opus, haiku, { ...opus, modelId: "sonnet" }];
  const on = () => models.map((model) => isOn(harness.getLatest().settings, model));
  await harness.mount();
  try {
    await harness.waitFor((state) => state.settings !== null);
    for (const model of models)
      await harness.run((state) => state.submit({ edit: turnOff(model) }));
    await harness.waitFor(() => on().every((value) => !value));
    expect(save).toHaveBeenCalledTimes(1);

    first.resolve();
    await harness.waitFor((state) => state.failureMessages.length === 2);
    expect(harness.getLatest().failureMessages).toEqual([
      "The host is busy (2).",
      "The host is busy (3).",
    ]);
    expect(on()).toEqual([false, true, true]);

    await harness.run((state) => state.retryFailures());
    await harness.waitFor(({ isSaving, failureMessages }) => !isSaving && !failureMessages.length);
    expect(save).toHaveBeenCalledTimes(5);
    expect(on()).toEqual([false, false, false]);
    expect(saved).toEqual(harness.getLatest().settings!);
  } finally {
    await harness.unmount();
  }
});

test.each(["question", "failure"] as const)(
  "the page shows a %s again when the user left before the host answered",
  async (outcome) => {
    const impact = {
      uses: [
        {
          owner: { type: "level", runnerId: null },
          slot: { kind: "default" },
          model: opus,
        } as const,
      ],
      failures: [],
    };
    const answer = Promise.withResolvers<void>();
    const save = mock(async ({ edit, confirmed }: ModelSettingsUpdateInput) => {
      await answer.promise;
      if (save.mock.calls.length > 1)
        return {
          status: "saved",
          settings: applyModelSettingsEdit(EMPTY_MODEL_SETTINGS, edit),
        } as const;
      if (outcome === "failure") throw new Error("The host is busy.");
      expect(confirmed).toBeUndefined();
      return { status: "unconfirmed", impact } as const;
    });
    const visit = openPage({
      modelSettingsRead: async () => EMPTY_MODEL_SETTINGS,
      modelSettingsUpdate: save,
    });
    const first = visit();
    await first.mount();
    await first.waitFor((state) => state.settings !== null);
    await first.run((state) => state.submit({ edit: turnOff(opus) }));
    await first.unmount();
    answer.resolve();

    const second = visit();
    await second.mount();
    try {
      await second.waitFor(({ isSaving }) => !isSaving);
      const state = second.getLatest();
      expect(isOn(state.settings, opus)).toBe(true);
      expect(state.question?.impact).toEqual(outcome === "question" ? impact : undefined);
      expect(state.failureMessages).toEqual(outcome === "failure" ? ["The host is busy."] : []);

      await second.run((current) =>
        outcome === "question" ? current.confirm() : current.retryFailures(),
      );
      await second.waitFor(({ isSaving, settings }) => !isSaving && !isOn(settings, opus));
      expect(save.mock.calls[1]?.[0].confirmed).toEqual(
        outcome === "question" ? impact : undefined,
      );
      const { question, failureMessages } = second.getLatest();
      expect([question, failureMessages]).toEqual([null, []]);
    } finally {
      await second.unmount();
    }
  },
);
