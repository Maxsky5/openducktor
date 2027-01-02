import {
  modelRefKey,
  type ModelSettingsEdit,
  type ModelSettingsImpact,
  type ModelSettingsUpdateInput,
} from "@openducktor/contracts";
import { canTurnModelsOff, type TurnOffEdit } from "@openducktor/core";
import {
  type Mutation,
  type QueryClient,
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { errorMessage } from "../lib/errors";
import { saveModelSettings } from "../queries/model-settings";
import { MODEL_SETTINGS_MUTATION_KEY, pendingModelUpdates } from "./use-model-settings";

/** An edit with what the host needs to check it. */
export type ModelUpdate = Omit<ModelSettingsUpdateInput, "confirmed">;

/** An edit that the host did not save, because it breaks defaults that the user must accept. */
export type UnconfirmedModelUpdate = {
  update: ModelUpdate & { edit: TurnOffEdit };
  impact: ModelSettingsImpact;
};

/** The part of an edit that still applies after a later edit of the user, or null. */
const withoutSuperseded = (
  edit: ModelSettingsEdit,
  later: ModelSettingsEdit,
): ModelSettingsEdit | null => {
  if (edit.runnerId !== later.runnerId) return edit;
  if (later.type === "reset") return null;
  if (edit.type !== "choices" || later.type !== "choices") return edit;
  if (edit.enabled === undefined || later.enabled === undefined) return edit;
  const changed = new Set(later.models.map(modelRefKey));
  const models = edit.models.filter((model) => !changed.has(modelRefKey(model)));
  return models.length ? { ...edit, models } : null;
};

/** What became of an edit. The mutation cache keeps the outcomes that wait for the user. */
type EditOutcome =
  /** The host saved the edit, or a later edit replaced it. */
  | { type: "done" }
  /** A later edit replaced a part, so the host must check the rest. */
  | { type: "rest"; update: ModelUpdate }
  | ({ type: "question" } & UnconfirmedModelUpdate)
  | { type: "failure"; update: ModelUpdate; message: string };

// SAFETY: only `useModelSettingsEdits` uses the key, and `sendEdit` gives its data.
const outcomeOf = ({ state }: Pick<Mutation, "state">) => state.data as EditOutcome;

const isOutcome = <Type extends EditOutcome["type"]>(
  outcome: EditOutcome,
  type: Type,
): outcome is Extract<EditOutcome, { type: Type }> => outcome.type === type;

/** Sends one edit to the host. A failure is an outcome, so the page can offer the edit again. */
const sendEdit = async (
  client: QueryClient,
  sent: ModelSettingsUpdateInput,
): Promise<EditOutcome> => {
  const { confirmed: _confirmed, ...update } = sent;
  /** The edit without the parts that the user changed again while it waited for the host. */
  const remaining = () =>
    pendingModelUpdates(client)
      .filter((pending) => pending !== sent)
      .reduce<ModelSettingsEdit | null>(
        (edit, later) => edit && withoutSuperseded(edit, later.edit),
        sent.edit,
      );
  try {
    const result = await saveModelSettings(client, sent);
    if (result.status === "saved") return { type: "done" };
    const edit = remaining();
    if (!edit || !canTurnModelsOff(edit)) return { type: "done" };
    return edit === sent.edit
      ? { type: "question", update: { ...update, edit }, impact: result.impact }
      : { type: "rest", update: { ...update, edit } };
  } catch (cause) {
    const edit = remaining();
    return edit
      ? { type: "failure", update: { ...update, edit }, message: errorMessage(cause) }
      : { type: "done" };
  }
};

/**
 * Sends the edits of the Models page to the host, one at a time in the order of the clicks. The host
 * checks each edit against the saved defaults. It saves the edit, or returns the defaults that the
 * edit breaks for the user to accept. The questions and the failures stay in the mutation cache, so
 * the page shows them again when the user left it before the host answered.
 */
export function useModelSettingsEdits() {
  const client = useQueryClient();
  const outcomes = useMutationState({
    filters: { mutationKey: MODEL_SETTINGS_MUTATION_KEY, status: "success" },
    select: outcomeOf,
  });
  const { mutate } = useMutation({
    mutationKey: MODEL_SETTINGS_MUTATION_KEY,
    scope: { id: MODEL_SETTINGS_MUTATION_KEY[0] },
    // An outcome stays until the user answers it.
    gcTime: Number.POSITIVE_INFINITY,
    mutationFn: (sent: ModelSettingsUpdateInput) => sendEdit(client, sent),
    onSuccess: (outcome, sent) => {
      if (outcome.type === "question" || outcome.type === "failure") return;
      const cache = client.getMutationCache();
      const settled = cache.find({ predicate: ({ state }) => state.variables === sent });
      if (settled) cache.remove(settled);
      if (outcome.type === "rest") mutate({ ...outcome.update });
    },
  });
  // The actions read the outcomes from the cache, so they keep one identity.
  const actions = useMemo(() => {
    const cache = client.getMutationCache();
    /** Takes the outcomes of a type out of the cache, the oldest first. */
    const take = <Type extends EditOutcome["type"]>(type: Type, limit = Infinity) => {
      const taken: Extract<EditOutcome, { type: Type }>[] = [];
      for (const mutation of cache.findAll({
        mutationKey: MODEL_SETTINGS_MUTATION_KEY,
        status: "success",
      })) {
        const outcome = outcomeOf(mutation);
        if (!isOutcome(outcome, type) || taken.length >= limit) continue;
        cache.remove(mutation);
        taken.push(outcome);
      }
      return taken;
    };
    /** Ends the question, and sends its edit again. */
    const answer = (withImpact: boolean) => {
      for (const { update, impact } of take("question", 1))
        mutate({ ...update, ...(withImpact && { confirmed: impact }) });
    };
    return {
      /** Saves a new edit of the user. The user saw the earlier failures, so they end. */
      submit: (update: ModelUpdate) => {
        take("failure");
        mutate({ ...update });
      },
      retryFailures: () => {
        for (const { update } of take("failure")) mutate({ ...update });
      },
      cancel: () => void take("question", 1),
      confirm: () => answer(true),
      /** Lets the host read the defaults again. */
      checkAgain: () => answer(false),
    };
  }, [client, mutate]);
  return {
    actions,
    /** The messages of the edits that did not save. */
    failureMessages: outcomes.flatMap((outcome) =>
      outcome.type === "failure" ? [outcome.message] : [],
    ),
    /** The edit that waits for the user. */
    question: outcomes.find((outcome) => isOutcome(outcome, "question")) ?? null,
  };
}
