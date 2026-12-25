import { defaultRuntimeProfileId, resolveRuntimeProfileId } from "@openducktor/contracts";
import type {
  RuntimeHandoffOwner,
  RuntimeHandoffCommandDependencies,
} from "./runtime-handoff-command-types";
import type {
  AgentMessageTarget,
  AgentModelCatalog,
  AgentModelDescriptor,
  AgentChatHandoffSendInput,
  AgentSessionUserMessagePart,
  RuntimeDescriptor,
} from "@openducktor/contracts";
import {
  agentSessionRefKey,
  disabledSelectionMessage,
  findCatalogModel,
  readAttachmentValidationError,
  resolveSavedSessionModel,
} from "@openducktor/core";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import { hasBlockingInput, hasSessionWork } from "./session-foreground-readiness";

const invalid = (message: string) => new HostValidationError({ field: "handoff", message });

/**
 * Waits for the first start of each runtime of a chat, also the earlier ones. A read of the chat
 * history needs them all, so call this before the caller takes a lock.
 */
export const waitForChatRuntimes = (
  { waitForRuntimeStart }: Pick<RuntimeHandoffCommandDependencies, "waitForRuntimeStart">,
  { links, active }: Pick<RuntimeHandoffOwner, "links" | "active">,
) =>
  Effect.forEach(
    [...links.map(({ from }) => from), active],
    ({ runtimeKind, runtimeProfileId }) =>
      waitForRuntimeStart(resolveRuntimeProfileId(runtimeKind, runtimeProfileId)),
    { discard: true },
  );

export const readHandoffDestination = (
  queries: RuntimeHandoffCommandDependencies["queries"],
  input: AgentChatHandoffSendInput,
  owner: RuntimeHandoffOwner,
  source: AgentMessageTarget,
  forSubagent: boolean,
) =>
  Effect.gen(function* () {
    const sourceProfileId =
      owner.active.runtimeProfileId ?? defaultRuntimeProfileId(source.runtimeKind);
    const targetProfileId =
      input.destination.runtimeProfileId ?? defaultRuntimeProfileId(input.destination.runtimeKind);
    const target = {
      runnerId: source.runnerId,
      workspaceId: source.workspaceId,
      workingDirectory: source.workingDirectory,
      runtimeKind: input.destination.runtimeKind,
      runtimeProfileId: targetProfileId,
      sessionScope: owner.scope,
    };
    if (targetProfileId === sourceProfileId)
      return yield* invalid("Choose a model on another runtime or runtime profile.");
    const catalog = yield* queries.loadRuntimeCatalog(
      forSubagent ? { ...target, forSubagent } : target,
    );
    const models = catalog.models?.status === "available" ? catalog.models.catalog : null;
    const disabled = disabledSelectionMessage(
      models,
      input.destination,
      models?.disabledProfileName ?? targetProfileId,
    );
    if (disabled) return yield* invalid(disabled);
    const model = findCatalogModel(models, input.destination);
    if (!models || !model)
      return yield* invalid(
        "The selected destination model is unavailable. Refresh the model list and choose a model.",
      );
    const promptInput = catalog.runtime?.capabilities.promptInput;
    if (!promptInput)
      return yield* invalid("Refresh the destination catalog before switching runtimes.");
    return { target, targetProfileId, model, models, promptInput };
  });

export const prepareHandoffModel = (
  catalog: AgentModelCatalog,
  model: AgentChatHandoffSendInput["destination"],
) => {
  const decision = resolveSavedSessionModel({
    catalog,
    runtimeKind: model.runtimeKind,
    savedSelection: model,
    defaultSelection: null,
  });
  if (decision.kind === "blocked") return Effect.fail(invalid(decision.message));
  if (!decision.selection)
    return Effect.fail(invalid("Refresh the destination catalog and select a model."));
  return Effect.succeed({ ...decision.selection, runtimeKind: model.runtimeKind });
};

export const unsupportedHandoffParts = (
  parts: AgentSessionUserMessagePart[],
  promptInput: RuntimeDescriptor["capabilities"]["promptInput"],
  model: AgentModelDescriptor,
) =>
  parts.flatMap((part, index) => {
    if (part.kind === "slash_command")
      return [{ index, reason: "Send runtime commands in their original runtime." }];
    if (part.kind === "attachment") {
      const reason = promptInput.supportsAttachments
        ? readAttachmentValidationError(part.attachment, model.attachmentSupport, model.modelName)
        : "The destination runtime cannot send attachments.";
      return reason ? [{ index, reason }] : [];
    }
    const kind =
      part.kind === "file_reference" && part.file.kind === "directory"
        ? "folder_reference"
        : part.kind;
    return promptInput.supportedParts.includes(kind)
      ? []
      : [
          {
            index,
            reason: `The destination runtime cannot send this ${kind.replaceAll("_", " ")}.`,
          },
        ];
  });

export const requireHandoffSourceReady = (
  source: AgentMessageTarget,
  {
    runtime,
    subagents,
    ensureNoScheduledWork,
  }: Pick<RuntimeHandoffCommandDependencies, "ensureNoScheduledWork"> & {
    runtime: Pick<RuntimeHandoffCommandDependencies["runtime"], "read" | "list">;
    subagents?: Pick<NonNullable<RuntimeHandoffCommandDependencies["subagents"]>, "family">;
  },
) =>
  Effect.gen(function* () {
    const live = yield* runtime.read(source);
    if (live.type !== "live" || live.session.statusUnavailableReason)
      return yield* invalid(
        "Reopen the source session to confirm its runtime status before switching.",
      );
    const family = subagents ? yield* subagents.family(source) : [source];
    const snapshots = yield* runtime.list({
      runnerId: source.runnerId,
      workspaceId: source.workspaceId,
    });
    const members = new Map(family.map((ref) => [agentSessionRefKey(ref), ref]));
    const sourceKey = agentSessionRefKey(source);
    const descendants = [live.session];
    for (const snapshot of snapshots) {
      const key = agentSessionRefKey(snapshot.ref);
      if (key !== sourceKey && members.has(key)) descendants.push(snapshot);
    }
    // A managed child can run on another harness and have native children of its own.
    for (const parent of descendants) {
      for (const child of snapshots) {
        if (
          child.ref.runtimeKind !== parent.ref.runtimeKind ||
          child.parentExternalSessionId !== parent.ref.externalSessionId
        )
          continue;
        const key = agentSessionRefKey(child.ref);
        if (members.has(key)) continue;
        members.set(key, child.ref);
        descendants.push(child);
      }
    }
    if (descendants.some((session) => session.statusUnavailableReason))
      return yield* invalid("Check the connection to each child session before switching.");
    if (descendants.some((session) => hasBlockingInput(session) || session.pendingQuestions.length))
      return yield* invalid("Resolve the source's questions and approvals before switching.");
    if (
      descendants.some(({ goal }) => goal && goal.status !== "ended" && goal.status !== "complete")
    )
      return yield* invalid("End the source's goal before switching.");
    if (descendants.some(hasSessionWork))
      return yield* invalid(
        "Wait for the source and its child agents to finish, or stop their work.",
      );
    yield* ensureNoScheduledWork([...members.values()]);
  });
