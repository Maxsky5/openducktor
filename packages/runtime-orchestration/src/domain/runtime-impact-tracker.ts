import {
  defaultRuntimeProfileId,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { reviewedSession } from "./runtime-impact-review";

export type RuntimeImpactChange = {
  readonly runtimeKinds: RuntimeKind[];
  readonly runtimeProfileIds: RuntimeProfileId[];
};

const snapshotProfileId = (snapshot: AgentSessionLiveSnapshot): RuntimeProfileId =>
  snapshot.runtimeProfileId ??
  snapshot.model?.runtimeProfileId ??
  defaultRuntimeProfileId(snapshot.ref.runtimeKind);

/**
 * Follows live-session events and tells which runtime kinds and profiles changed their reviewed
 * sessions: a session joined, left, or changed a reviewed field. Transcript and context updates
 * change nothing. An open restart or settings review reads its impact again for these profiles.
 */
export const createRuntimeImpactTracker = () => {
  const reviewed = new Map<
    string,
    { ref: AgentSessionLiveRef; profileId: RuntimeProfileId; fields: string }
  >();
  return (envelope: AgentSessionLiveEnvelope): RuntimeImpactChange => {
    const changedKinds = new Set<RuntimeKind>();
    const changedProfiles = new Set<RuntimeProfileId>();
    const put = (snapshot: AgentSessionLiveSnapshot) => {
      const key = agentSessionRefKey(snapshot.ref);
      const profileId = snapshotProfileId(snapshot);
      const fields = JSON.stringify(reviewedSession(snapshot));
      const existing = reviewed.get(key);
      if (existing?.fields !== fields || existing.profileId !== profileId) {
        changedKinds.add(snapshot.ref.runtimeKind);
        changedProfiles.add(profileId);
        if (existing && existing.profileId !== profileId) {
          changedProfiles.add(existing.profileId);
        }
      }
      reviewed.set(key, { ref: snapshot.ref, profileId, fields });
    };
    const drop = (ref: AgentSessionLiveRef) => {
      const key = agentSessionRefKey(ref);
      const existing = reviewed.get(key);
      if (existing) {
        reviewed.delete(key);
        changedKinds.add(ref.runtimeKind);
        changedProfiles.add(existing.profileId);
      }
    };
    if (envelope.type === "session_upsert") put(envelope.session);
    if (envelope.type === "session_removed") drop(envelope.ref);
    if (envelope.type === "snapshot") {
      // A workspace snapshot replaces every session of that workspace on its runner.
      const listed = new Set(envelope.sessions.map((session) => agentSessionRefKey(session.ref)));
      for (const [key, entry] of reviewed) {
        if (
          entry.ref.runnerId === envelope.runnerId &&
          entry.ref.workspaceId === envelope.workspaceId &&
          !listed.has(key)
        )
          drop(entry.ref);
      }
      for (const session of envelope.sessions) put(session);
    }
    return {
      runtimeKinds: [...changedKinds],
      runtimeProfileIds: [...changedProfiles],
    };
  };
};
