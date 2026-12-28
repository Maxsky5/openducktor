import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  resolveRuntimeProfileId,
  type AgentChatRef,
  type AgentSessionModelSelection,
  type AgentSessionUserMessagePart,
  type HandoffLink,
  type RuntimeProfileId,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { findCatalogModel, type AgentModelCatalog } from "@openducktor/core";
import { use, useCallback, useMemo, useSyncExternalStore } from "react";
import { createStore } from "zustand/vanilla";
import { useClientConnection, useHostClient } from "../../connection/client-connection-react";
import type { ClientConnection } from "../../connection/client-connection";
import { useRuntimeAvailabilityContext } from "../../app-state/app-state-contexts";
import {
  agentSessionIdentityKey,
  matchesAgentSessionIdentity,
  handoffLinkIdentities,
} from "../../lib/agent-session-identity";
import { perConnection } from "../../lib/per-connection";
import { isRuntimeProfileEnabled } from "../../lib/runtime-profile-eligibility";
import { resolveKnownRuntimeProfiles } from "../../lib/runtime-profile-labels";
import { useRuntimeModelCatalogs } from "../../queries/use-runtime-model-catalogs";
import type { AgentSessionIdentity, RuntimeHandoffDirection } from "../../types/agent-orchestrator";
import {
  AgentSessionsContext,
  useAgentSessionsContext,
  useHostRuntimeProfiles,
} from "../session-contexts";
import type { AgentSessionsStore } from "../agent-sessions-store";
import type { WorkspaceCheckoutRef } from "../../workspaces/workspace-runner";
import { workspaceSessionIdentity } from "../agent-orchestrator/session-read-model/workspace-session-records";
import {
  buildModelPickerRuntimesFromCatalogs,
  modelPickerRuntimeProfileId,
  sortModelPickerRuntimes,
  type ModelPickerRuntime,
  type ModelPickerValue,
} from "../model-selection/model-picker-model";
import {
  type HandoffDeliverySnapshot,
  type HandoffDeliveryState,
  createHandoffDelivery,
  handoffReplyForHost,
  observeHandoffCommit,
  readHandoffDelivery,
} from "./runtime-handoff-delivery";

export type HandoffSelection = {
  model: AgentSessionModelSelection;
  descriptor: AgentModelCatalog["models"][number];
  supportsAttachments: boolean;
};
type HandoffUIState = HandoffDeliveryState & { selection?: HandoffSelection | undefined };

const EMPTY: HandoffUIState = Object.freeze({});
const storeFor = perConnection(() =>
  createStore<ReadonlyMap<string, HandoffUIState>>(() => new Map()),
);
const selectionKey = (workspaceId: string, identity: AgentSessionIdentity) =>
  JSON.stringify([workspaceId, agentSessionIdentityKey(identity)]);

const useHandoffState = (
  workspaceId: string | null,
  identity: AgentSessionIdentity | null,
  followAccepted = false,
) => {
  const connection = useClientConnection();
  const store = storeFor(connection);
  const sessions = use(AgentSessionsContext);
  const readHostEpoch = sessions?.getHandoffHostEpoch ?? noHostEpoch;
  const hostEpoch = useSyncExternalStore(
    sessions?.subscribe ?? noSubscription,
    readHostEpoch,
    readHostEpoch,
  );
  const ownKey = workspaceId && identity ? selectionKey(workspaceId, identity) : null;
  const readKey = () => {
    if (followAccepted && identity && workspaceId) {
      for (const [source, state] of store.getState()) {
        const handoff = handoffReplyForHost(state, hostEpoch)?.response?.handoff;
        if (
          handoff?.chat.workspaceId === workspaceId &&
          (state.attempt || !handoff.committed) &&
          handoff.acceptedLink &&
          matchesAgentSessionIdentity(handoffLinkIdentities(handoff.acceptedLink).to, identity)
        )
          return source;
      }
    }
    return ownKey;
  };
  const key = useSyncExternalStore(store.subscribe, readKey, readKey);
  // The commands change only with the key, so the controls that take them keep their props.
  const commands = useMemo(() => {
    const read = () => (key ? (store.getState().get(key) ?? EMPTY) : EMPTY);
    const set = (changes: Partial<HandoffUIState>) => {
      if (!key) return;
      store.setState(
        (current) => new Map(current).set(key, { ...current.get(key), ...changes }),
        true,
      );
    };
    const select = (selection: HandoffSelection | undefined) => {
      if (read().attempt) return false;
      set({ selection, reply: undefined, hideSettled: true });
      return true;
    };
    return {
      read,
      set,
      choose: (model: ModelPickerValue, descriptor: HandoffSelection["descriptor"]) =>
        select({
          model,
          descriptor,
          supportsAttachments:
            RUNTIME_DESCRIPTORS_BY_KIND[model.runtimeKind].capabilities.promptInput
              .supportsAttachments,
        }),
      clear: () => select(undefined),
    };
  }, [store, key]);
  const state = useSyncExternalStore(store.subscribe, commands.read, commands.read);
  return { state, hostEpoch, ...commands };
};

export const useHandoffSelection = (
  workspaceId: string | null,
  identity: AgentSessionIdentity | null,
) => {
  const { state, choose, clear } = useHandoffState(workspaceId, identity);
  return { selection: state.selection, choose, clear };
};

export const useHandoffModelRuntimes = ({
  checkout,
  identity,
  runtimeProfileId,
  open,
}: {
  /** The checkout of the workspace of the session. */
  checkout: WorkspaceCheckoutRef | null;
  identity: AgentSessionIdentity | null;
  runtimeProfileId?: RuntimeProfileId | null | undefined;
  open: boolean;
}) => {
  const { allRuntimeDefinitions, availableRuntimeDefinitions, loadRepoRuntimeCatalog } =
    useRuntimeAvailabilityContext(identity?.runnerId);
  const hostProfiles = useHostRuntimeProfiles(identity?.runnerId);
  const sourceProfileId = identity
    ? resolveRuntimeProfileId(identity.runtimeKind, runtimeProfileId)
    : null;
  const knownProfiles = useMemo(
    () => (open ? resolveKnownRuntimeProfiles(hostProfiles, allRuntimeDefinitions) : []),
    [allRuntimeDefinitions, hostProfiles, open],
  );
  const kindOrder = useMemo(
    () => allRuntimeDefinitions.map((runtime) => runtime.kind),
    [allRuntimeDefinitions],
  );
  const { catalogProfiles, enabledProfileIds } = useMemo(() => {
    if (!open || !identity || !sourceProfileId) {
      return { catalogProfiles: [], enabledProfileIds: [] };
    }
    const availableKinds = new Set(availableRuntimeDefinitions.map((runtime) => runtime.kind));
    // A disabled profile is not a handoff destination, so the picker never lists it.
    const destinations = knownProfiles.filter(
      (entry) =>
        entry.id !== sourceProfileId &&
        isRuntimeProfileEnabled(entry.status, entry.runtimeKind, availableKinds),
    );
    return {
      catalogProfiles: destinations.map((entry) => ({
        runtimeKind: entry.runtimeKind,
        runtimeProfileId: entry.id,
      })),
      enabledProfileIds: destinations.map((entry) => entry.id),
    };
  }, [availableRuntimeDefinitions, identity, knownProfiles, open, sourceProfileId]);

  const { resources } = useRuntimeModelCatalogs({
    checkout,
    workingDirectory: identity?.workingDirectory,
    runtimeProfiles: catalogProfiles,
    enabledProfileIds,
    loadRuntimeCatalog: loadRepoRuntimeCatalog,
  });
  const runtimes = useMemo(
    () =>
      buildModelPickerRuntimesFromCatalogs({
        runtimeDefinitions: allRuntimeDefinitions,
        profileTargets: catalogProfiles,
        profiles: knownProfiles,
        resources,
        enabledProfileIds: new Set(enabledProfileIds),
      }),
    [allRuntimeDefinitions, catalogProfiles, enabledProfileIds, knownProfiles, resources],
  );
  const merge = useCallback(
    (sourceRuntimes: readonly ModelPickerRuntime[]) =>
      sortModelPickerRuntimes([...sourceRuntimes, ...runtimes], kindOrder),
    [kindOrder, runtimes],
  );
  const find = useCallback(
    (value: ModelPickerValue) => {
      const targetProfileId = resolveRuntimeProfileId(value.runtimeKind, value.runtimeProfileId);
      return findCatalogModel(
        resources.find((resource) => resource.runtimeProfileId === targetProfileId)?.catalog,
        value,
      );
    },
    [resources],
  );
  return useMemo(() => ({ runtimes, merge, find }), [find, merge, runtimes]);
};

/**
 * Shared model-selection controller for runtime handoffs across desktop and mobile.
 * Owns source profile resolution, destination catalog loading/merging, and routing picks
 * between the current runtime profile and a handoff destination.
 */
export const useHandoffModelSelection = ({
  checkout,
  identity,
  runtimeProfileId,
  open,
  sourceRuntimes,
  onSelectCurrentRuntime,
}: {
  /** The checkout of the workspace of the session. */
  checkout: WorkspaceCheckoutRef | null;
  identity: AgentSessionIdentity | null;
  runtimeProfileId?: RuntimeProfileId | null | undefined;
  open: boolean;
  sourceRuntimes: readonly ModelPickerRuntime[];
  onSelectCurrentRuntime: (value: ModelPickerValue) => void;
}) => {
  const sourceProfileId = identity
    ? resolveRuntimeProfileId(identity.runtimeKind, runtimeProfileId)
    : null;
  const { selection, choose, clear } = useHandoffSelection(checkout?.workspaceId ?? null, identity);
  const includeDestinations = open || Boolean(selection);
  const destinations = useHandoffModelRuntimes({
    checkout,
    identity,
    runtimeProfileId: sourceProfileId,
    open: includeDestinations,
  });
  const runtimes = useMemo(
    () =>
      includeDestinations && sourceProfileId
        ? destinations.merge(
            sourceRuntimes.filter(
              (runtime) => modelPickerRuntimeProfileId(runtime) === sourceProfileId,
            ),
          )
        : [...sourceRuntimes],
    [destinations, includeDestinations, sourceProfileId, sourceRuntimes],
  );
  const selectValue = useCallback(
    (value: ModelPickerValue): void => {
      if (!identity || !sourceProfileId) {
        onSelectCurrentRuntime(value);
        return;
      }
      const targetProfileId = resolveRuntimeProfileId(value.runtimeKind, value.runtimeProfileId);
      if (value.runtimeKind === identity.runtimeKind && targetProfileId === sourceProfileId) {
        if (clear()) {
          onSelectCurrentRuntime(value);
        }
        return;
      }
      const descriptor = destinations.find(value);
      if (descriptor) {
        choose(value, descriptor);
      }
    },
    [choose, clear, destinations, identity, onSelectCurrentRuntime, sourceProfileId],
  );
  return {
    sourceProfileId,
    handoffSelection: selection,
    handoffPending: selection !== undefined,
    runtimes,
    selectValue,
    clearHandoff: clear,
  };
};

export type RuntimeHandoffNotice = {
  direction: RuntimeHandoffDirection;
  destinationModel: string | undefined;
  title: string;
  details: string;
  check: (() => Promise<void>) | null;
  cancel: (() => boolean) | null;
};

const projectHandoffNotice = (
  delivery: HandoffDeliverySnapshot,
  selection: HandoffSelection | undefined,
  identity: AgentSessionIdentity | null,
  sourceProfileId?: RuntimeProfileId | null,
) => {
  const { latest, pending, reply } = delivery;
  const destination = latest?.handoff?.destination ?? selection?.model;
  const link = latest?.handoff?.acceptedLink;
  const from = link?.from.runtimeKind ?? identity?.runtimeKind;
  const to = link?.to.runtimeKind ?? destination?.runtimeKind;
  if (!from || !to || (latest?.handoff?.committed && !latest.failure)) return null;
  const fromProfileId = link?.from.runtimeProfileId ?? sourceProfileId ?? undefined;
  const toProfileId = link?.to.runtimeProfileId ?? destination?.runtimeProfileId ?? undefined;
  let title = "Handoff pending";
  if (pending) title = "Sending handoff…";
  else if (reply?.error || latest?.failure) title = "Handoff needs attention";
  const details =
    reply?.error ??
    (latest?.failure
      ? `${latest.failure.message} ${latest.failure.nextAction}`
      : "Sending can share earlier messages and some chat activity.");
  const direction: RuntimeHandoffDirection = { from, to };
  if (fromProfileId) {
    direction.fromProfileId = fromProfileId;
  }
  if (toProfileId) {
    direction.toProfileId = toProfileId;
  }
  return {
    direction,
    destinationModel: selection?.descriptor.modelName ?? destination?.modelId,
    title,
    details,
  } satisfies Omit<RuntimeHandoffNotice, "check" | "cancel">;
};

function useLiveHandoffObservation(identity: AgentSessionIdentity | null) {
  const sessions = use(AgentSessionsContext);
  const read = () => (identity ? sessions?.getHandoffOperation(identity) : undefined);
  return useSyncExternalStore(sessions?.subscribe ?? noSubscription, read, read);
}
const noSubscription = () => () => {};
const noHostEpoch = () => null;

export function useHandoffObservation(
  identity: AgentSessionIdentity | null,
  workspaceId: string | null,
) {
  const observed = useLiveHandoffObservation(identity);
  const { state, hostEpoch } = useHandoffState(workspaceId, observed?.ref ?? identity, true);
  return readHandoffDelivery(observed, state, hostEpoch).latest;
}

export function subscribeHandoffCommit(
  connection: ClientConnection,
  sessions: AgentSessionsStore,
  workspaceId: string,
  source: AgentSessionIdentity,
  onCommit: (link: HandoffLink) => void,
) {
  const store = storeFor(connection);
  const key = selectionKey(workspaceId, source);
  return observeHandoffCommit(
    sessions,
    source,
    { read: () => store.getState().get(key) ?? EMPTY, subscribe: store.subscribe },
    onCommit,
  );
}

export const useRuntimeHandoff = (
  chat: AgentChatRef | null,
  identity: AgentSessionIdentity | null,
  sourceProfileId?: RuntimeProfileId | null,
) => {
  const client = useHostClient();
  const sessions = useAgentSessionsContext();
  const observed = useLiveHandoffObservation(identity);
  const source = observed?.handoff && !observed.handoff.committed ? observed.ref : identity;
  const { state, hostEpoch, read, set, clear } = useHandoffState(
    chat?.workspaceId ?? null,
    source,
    true,
  );
  const snapshot = readHandoffDelivery(observed, state, hostEpoch);
  const { latest, blocked, waitingForLocalDraft, pending } = snapshot;
  const committed = latest?.handoff?.committed === true;
  const notice = projectHandoffNotice(
    snapshot,
    state.selection,
    snapshot.reply?.response?.ref ?? observed?.ref ?? source,
    sourceProfileId,
  );
  const delivery = useMemo(
    () => createHandoffDelivery({ client, sessions, chat, identity, read, set }),
    [client, sessions, chat, identity, read, set],
  );
  const releaseLocalDraft = useCallback(() => {
    const { reply } = read();
    set({
      attempt: undefined,
      selection: undefined,
      reply: reply?.error === undefined ? reply : { ...reply, error: undefined },
    });
  }, [read, set]);
  const send = useCallback(
    (parts: AgentSessionUserMessagePart[]) => {
      const destination = read().selection?.model;
      return destination ? delivery.send(destination, parts) : Promise.resolve(false);
    },
    [delivery, read],
  );
  const enabled = chat !== null && identity !== null;
  const workspaceId = chat?.workspaceId ?? null;
  const { selection } = state;
  const acceptedLink = latest?.handoff?.acceptedLink;
  const acceptedModel = latest?.handoff?.destination;
  const committedLink = committed ? acceptedLink : undefined;
  const check = blocked && !pending ? delivery.check : null;
  const cancel = !blocked ? clear : null;
  // Chats pass this to memoized composer models, so it changes only with its values.
  return useMemo(
    () => ({
      send,
      enabled,
      workspaceId,
      identity,
      selection,
      blocked,
      waitingForLocalDraft,
      releaseLocalDraft,
      acceptedLink,
      acceptedModel,
      committedLink,
      notice: notice ? { ...notice, check, cancel } : null,
    }),
    [
      send,
      enabled,
      workspaceId,
      identity,
      selection,
      blocked,
      waitingForLocalDraft,
      releaseLocalDraft,
      acceptedLink,
      acceptedModel,
      committedLink,
      notice,
      check,
      cancel,
    ],
  );
};

export function handoffLinksWithAcceptance(
  links: HandoffLink[] | undefined,
  link: HandoffLink | undefined,
) {
  if (
    !link ||
    links?.some((known) =>
      matchesAgentSessionIdentity(handoffLinkIdentities(known).to, handoffLinkIdentities(link).to),
    )
  )
    return links;
  return [...(links ?? []), link];
}

export function projectAcceptedWorkspaceChat(
  record: WorkspaceSession,
  link: HandoffLink | undefined,
  model: AgentSessionModelSelection | undefined,
): WorkspaceSession {
  if (
    !link ||
    !matchesAgentSessionIdentity(handoffLinkIdentities(link).from, workspaceSessionIdentity(record))
  )
    return record;
  const nextRecord: WorkspaceSession = {
    ...record,
    externalSessionId: link.to.externalSessionId,
    runtimeKind: link.to.runtimeKind,
    selectedModel: model ?? record.selectedModel,
    handoff: { links: handoffLinksWithAcceptance(record.handoff?.links, link)! },
  };
  if (link.to.runtimeProfileId) {
    nextRecord.runtimeProfileId = link.to.runtimeProfileId;
  }
  return nextRecord;
}
