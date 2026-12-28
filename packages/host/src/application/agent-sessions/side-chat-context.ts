import { readRunnerId } from "../../ports/runner-registry-port";
import { resolveRuntimeProfileId } from "@openducktor/contracts";
import type {
  AgentChatRef,
  AgentMessageTarget,
  AgentSessionControlSendInput,
  AgentSessionModelSelection,
  AgentSessionUserMessagePart,
  HandoffNativeSession,
  HandoffContextPrefix,
} from "@openducktor/contracts";
import { agentSessionRefKey, agentSessionRefsEqual, findCatalogModel } from "@openducktor/core";
import { Effect } from "effect";
import { HostValidationError, toHostOperationError } from "../../effect/host-errors";
import type { SideChatCopy, SideChatRow } from "../../ports/side-chat-store-port";
import type {
  RuntimeHandoffCommandDependencies,
  RuntimeHandoffOwner,
} from "./runtime-handoff-command-types";
import {
  prepareRuntimeHandoffHistory,
  type InheritedHistory,
  type ReadInheritedHistory,
} from "./runtime-handoff-history";
import { sideChatRange } from "./side-chat-history";

export const invalidSideChat = (message: string) =>
  new HostValidationError({ field: "sideChat", message });
export const noContext = () =>
  invalidSideChat(
    "Earlier messages do not fit this model's available context. Choose a larger model or shorten the draft.",
  );
export const sideChatError = (cause: unknown) =>
  cause instanceof HostValidationError ? cause : toHostOperationError(cause, "sideChat");
const changed = () =>
  invalidSideChat(
    "The source messages have changed or are unavailable. Reopen the parent and start a new side chat.",
  );

export const nativeMember = (ref: HandoffNativeSession): HandoffNativeSession => ({
  runtimeKind: ref.runtimeKind,
  runtimeProfileId: ref.runtimeProfileId,
  externalSessionId: ref.externalSessionId,
  workingDirectory: ref.workingDirectory,
});

export const createSideChatContext = (
  deps: Pick<
    RuntimeHandoffCommandDependencies,
    | "runnerId"
    | "queries"
    | "readHistory"
    | "resolveOwner"
    | "readDestinationBudget"
    | "digestPrefix"
    | "admission"
  > & {
    readInheritedHistory: ReadInheritedHistory<AgentMessageTarget>;
  },
) => {
  const pending = new Map<
    string,
    {
      request: AgentSessionControlSendInput;
      transfer?: { admissionId: string; receipt: HandoffContextPrefix; copy: SideChatCopy };
    }
  >();

  const readSegments = (
    chat: AgentChatRef,
    owner: RuntimeHandoffOwner,
    through?: HandoffNativeSession,
  ) =>
    Effect.gen(function* () {
      const checkout = {
        runnerId: yield* readRunnerId(deps.runnerId),
        workspaceId: chat.workspaceId,
      };
      const members = [...owner.links.map(({ from }) => from), owner.active];
      const end = through
        ? members.findIndex((member) =>
            agentSessionRefsEqual({ ...member, ...checkout }, { ...through, ...checkout }),
          )
        : members.length - 1;
      if (end < 0) return yield* changed();
      return yield* Effect.forEach(members.slice(0, end + 1), (member) =>
        deps
          .readHistory({ ...member, ...checkout, sessionScope: owner.scope })
          .pipe(Effect.map((messages) => ({ member, messages }))),
      );
    });

  const inherit = (row: SideChatRow, members: readonly AgentMessageTarget[]) =>
    Effect.gen(function* () {
      if (!row.copy) return { inherited: undefined, copied: undefined };
      const { context, partialHistory } = row.copy;
      if ("member" in context) {
        if (!row.firstMessageId) return yield* changed();
        const saved = {
          ...context.member,
          runnerId: yield* readRunnerId(deps.runnerId),
          workspaceId: row.child.workspaceId,
        };
        const index = members.findIndex(
          (member) =>
            agentSessionRefsEqual(member, saved) &&
            (!saved.runtimeProfileId ||
              resolveRuntimeProfileId(member.runtimeKind, member.runtimeProfileId) ===
                saved.runtimeProfileId),
        );
        const ref = members[index];
        if (!ref) return yield* changed();
        const history = yield* deps.readInheritedHistory(ref, {
          firstMessageId: row.firstMessageId,
          prefix: context.prefix,
          digest: deps.digestPrefix,
        });
        if (!history) return yield* changed();
        return {
          inherited: { items: history.items, partialHistory },
          copied: { index, messages: history.messages },
        };
      }
      const range = sideChatRange(
        yield* readSegments(row.parent, yield* deps.resolveOwner(row.parent), context.source),
        deps.digestPrefix,
        context,
      );
      if (!range) return yield* changed();
      return { inherited: { ...range.history, partialHistory }, copied: undefined };
    }).pipe(Effect.mapError(sideChatError));

  const prepare = (
    target: AgentMessageTarget,
    model: AgentSessionModelSelection,
    parts: AgentSessionUserMessagePart[],
    inherited: InheritedHistory,
    key: string,
  ) =>
    Effect.gen(function* () {
      const { runnerId, workspaceId, workingDirectory, runtimeKind, runtimeProfileId } = target;
      let contextWindow: number | undefined;
      if (runtimeKind === "opencode") {
        const catalog = yield* deps.queries.loadRuntimeCatalog({
          runnerId,
          workspaceId,
          workingDirectory,
          runtimeKind,
          runtimeProfileId,
        });
        const models = catalog.models?.status === "available" ? catalog.models.catalog : null;
        contextWindow = findCatalogModel(models, model)?.contextWindow;
      }
      const budget = yield* deps.readDestinationBudget(target, model, contextWindow);
      const admissionId = deps.admission.create(target.runtimeKind, key);
      const history = prepareRuntimeHandoffHistory({
        ...budget,
        parts,
        segments: [],
        inherited,
        antigravityAdmissionId: target.runtimeKind === "antigravity" ? admissionId : undefined,
        digest: deps.digestPrefix,
      });
      if (!history?.receipt || !history.prefix) return yield* noContext();
      return {
        receipt: history.receipt,
        partialHistory: history.partialHistory,
        handoff: { admissionId, historyPrefix: history.prefix },
      };
    }).pipe(Effect.mapError(sideChatError));

  return {
    readSegments,
    inherit,
    prepare,
    pending,
    prepareFirst: (row: SideChatRow, request: AgentSessionControlSendInput) =>
      Effect.gen(function* () {
        const { inherited } = yield* inherit(row, [request]);
        if (!inherited) {
          pending.set(agentSessionRefKey(request), { request });
          return request;
        }
        const owner = yield* deps.resolveOwner(row.child);
        const model = owner.record?.selectedModel;
        if (!model)
          return yield* invalidSideChat(
            "Select a model before sending the first side chat message.",
          );
        const ready = yield* prepare(
          { ...request, runtimeProfileId: owner.active.runtimeProfileId },
          model,
          request.parts,
          inherited,
          JSON.stringify([row.id, request.submissionId]),
        );
        const copy = {
          partialHistory: ready.partialHistory,
          context: { member: owner.active, prefix: ready.receipt },
        };
        pending.set(agentSessionRefKey(request), {
          request,
          transfer: {
            admissionId: ready.handoff.admissionId,
            receipt: ready.receipt,
            copy,
          },
        });
        return { ...request, handoff: ready.handoff };
      }),
  };
};
