import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  defaultRuntimeProfileId,
  isDefaultRuntimeProfileId,
  resolveRuntimeProfileId,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileEntry,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import type {
  HostRuntimeProfileEntryMap,
  HostRuntimeProfileStatusMap,
  HostStatusSnapshot,
} from "../types/diagnostics";

export type RuntimeProfileDescriptorLike = Pick<
  RuntimeProfileEntry | RuntimeProfileSettings,
  "id" | "runtimeKind" | "name"
> & {
  readonly removed?: boolean | undefined;
};

/**
 * Returns the runtime profile entries of a host status snapshot.
 * Projects legacy snapshots (from hosts without `runtime.profiles.v1`) into default profile entries.
 */
export const runtimeProfilesOfSnapshot = (
  snapshot: HostStatusSnapshot | null | undefined,
): RuntimeProfileEntry[] => {
  if (!snapshot) return [];
  if (snapshot.runtimeProfiles && snapshot.runtimeProfiles.length > 0) {
    return snapshot.runtimeProfiles;
  }
  return snapshot.runtimes.map((status) => ({
    id: defaultRuntimeProfileId(status.kind),
    runtimeKind: status.kind,
    name: RUNTIME_DESCRIPTORS_BY_KIND[status.kind].label,
    removed: false,
    revision: status.revision,
    status,
  }));
};

export const toProfileById = (
  snapshot: HostStatusSnapshot | null | undefined,
): HostRuntimeProfileEntryMap => {
  const byId: HostRuntimeProfileEntryMap = {};
  for (const entry of runtimeProfilesOfSnapshot(snapshot)) {
    byId[entry.id] = entry;
  }
  return byId;
};

export const toStatusByProfileId = (
  snapshot: HostStatusSnapshot | null | undefined,
): HostRuntimeProfileStatusMap => {
  const byId: HostRuntimeProfileStatusMap = {};
  for (const entry of runtimeProfilesOfSnapshot(snapshot)) {
    if (entry.status) {
      byId[entry.id] = entry.status;
    }
  }
  return byId;
};

/**
 * Orders runtime profiles by `kindOrder` (when provided), putting each harness's default profile
 * first and sorting remaining profiles alphabetically by name/id unless `preserveOrder` is set.
 */
export const sortRuntimeProfiles = <
  T extends {
    readonly id: RuntimeProfileId;
    readonly runtimeKind: RuntimeKind;
    readonly name?: string | undefined;
  },
>(
  profiles: readonly T[],
  kindOrder?: readonly RuntimeKind[],
  options?: { readonly preserveOrder?: boolean | undefined },
): T[] => {
  const order = kindOrder ? new Map(kindOrder.map((kind, index) => [kind, index])) : null;
  return profiles.toSorted((left, right) => {
    if (order) {
      const kindDiff =
        (order.get(left.runtimeKind) ?? Number.MAX_SAFE_INTEGER) -
        (order.get(right.runtimeKind) ?? Number.MAX_SAFE_INTEGER);
      if (kindDiff !== 0) return kindDiff;
    }
    const leftDefault = isDefaultRuntimeProfileId(left.runtimeKind, left.id);
    const rightDefault = isDefaultRuntimeProfileId(right.runtimeKind, right.id);
    if (leftDefault !== rightDefault) return leftDefault ? -1 : 1;
    if (options?.preserveOrder) return 0;
    return (left.name ?? left.id).localeCompare(right.name ?? right.id);
  });
};

/** Joins harness and profile names with " · ", omitting the profile name when it matches the harness label. */
export const formatHarnessAndProfileName = (
  harnessLabel: string,
  profileName?: string | null | undefined,
): string => {
  const trimmedProfile = profileName?.trim() ?? "";
  if (
    trimmedProfile.length === 0 ||
    trimmedProfile.toLowerCase() === harnessLabel.trim().toLowerCase()
  ) {
    return harnessLabel;
  }
  return `${harnessLabel} · ${trimmedProfile}`;
};

/**
 * Returns non-removed host profiles matching `runtimeDefinitions`, ordered by definition order.
 * For any definition without an active host profile (such as legacy hosts or unloaded snapshots),
 * synthesizes its default profile entry.
 */
export const resolveKnownRuntimeProfiles = (
  hostProfiles: readonly RuntimeProfileEntry[],
  runtimeDefinitions: ReadonlyArray<Pick<RuntimeDescriptor, "kind" | "label">>,
): RuntimeProfileEntry[] => {
  const activeByKind = new Map<RuntimeKind, RuntimeProfileEntry[]>();
  for (const entry of hostProfiles) {
    if (entry.removed) continue;
    const list = activeByKind.get(entry.runtimeKind);
    if (list) {
      list.push(entry);
    } else {
      activeByKind.set(entry.runtimeKind, [entry]);
    }
  }
  return runtimeDefinitions.flatMap((definition): RuntimeProfileEntry[] => {
    const kindProfiles = activeByKind.get(definition.kind);
    if (kindProfiles && kindProfiles.length > 0) {
      return sortRuntimeProfiles(kindProfiles);
    }
    return [
      {
        id: defaultRuntimeProfileId(definition.kind),
        runtimeKind: definition.kind,
        name: definition.label,
        removed: false,
        revision: 0,
        status: null,
      },
    ];
  });
};

/** Profile column beside a separate harness label. */
export function modelProfileName(
  runtimeKind: RuntimeKind,
  runtimeProfileId: RuntimeProfileId,
  profiles: readonly RuntimeProfileEntry[],
) {
  return isDefaultRuntimeProfileId(runtimeKind, runtimeProfileId)
    ? "Default"
    : (profiles.find((profile) => profile.id === runtimeProfileId)?.name ?? runtimeProfileId);
}

export type FormattedRuntimeProfileLabel = {
  /** Harness label alone for single-profile harnesses; "Harness · Profile" for multi-profile or removed. */
  readonly label: string;
  /** The profile display name, or the harness label when unknown. */
  readonly profileName: string;
  /** The harness display label (e.g. "Codex"). */
  readonly harnessLabel: string;
  /** True when the profile name should be shown alongside the harness label. */
  readonly showProfileName: boolean;
  /** True when the profile was removed on the host. */
  readonly removed: boolean;
};

/**
 * Shared display label for a session or model's runtime profile.
 * - Shows only the harness label when the harness has at most 1 non-removed profile and the profile is not removed.
 * - Shows harness label + profile name when the harness has 2+ non-removed profiles (enabled or not).
 * - Always shows profile name and `removed: true` for removed profiles.
 */
export const formatRuntimeProfileLabel = ({
  runtimeKind,
  runtimeProfileId,
  profiles,
  descriptorLabel,
  forceProfileName = false,
}: {
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | null | undefined;
  profiles?: readonly RuntimeProfileDescriptorLike[] | undefined;
  descriptorLabel?: string | undefined;
  forceProfileName?: boolean | undefined;
}): FormattedRuntimeProfileLabel => {
  const harnessLabel = descriptorLabel ?? RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label;
  const resolvedId = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
  const allProfiles = profiles ?? [];
  const profile = allProfiles.find((entry) => entry.id === resolvedId) ?? null;
  const activeCountForKind = allProfiles.filter(
    (entry) => entry.runtimeKind === runtimeKind && entry.removed !== true,
  ).length;
  const removed = profile?.removed === true;
  const profileName = profile?.name ?? (resolvedId === runtimeKind ? harnessLabel : resolvedId);
  const showProfileName =
    forceProfileName || removed || activeCountForKind >= 2 || resolvedId !== runtimeKind;
  const label = showProfileName
    ? formatHarnessAndProfileName(harnessLabel, profileName)
    : harnessLabel;
  return {
    label,
    profileName,
    harnessLabel,
    showProfileName,
    removed,
  };
};

/** Formats source and destination profile labels for a runtime handoff pair. */
export const formatRuntimeHandoffLabels = ({
  fromKind,
  fromProfileId,
  toKind,
  toProfileId,
  profiles,
}: {
  fromKind: RuntimeKind;
  fromProfileId?: RuntimeProfileId | null | undefined;
  toKind: RuntimeKind;
  toProfileId?: RuntimeProfileId | null | undefined;
  profiles?: readonly RuntimeProfileDescriptorLike[] | undefined;
}) => {
  const sameHarness = fromKind === toKind;
  const source = formatRuntimeProfileLabel({
    runtimeKind: fromKind,
    runtimeProfileId: fromProfileId,
    profiles,
    forceProfileName: sameHarness,
  });
  const destination = formatRuntimeProfileLabel({
    runtimeKind: toKind,
    runtimeProfileId: toProfileId,
    profiles,
    forceProfileName: sameHarness,
  });
  return {
    sameHarness,
    source,
    destination,
    compactSourceLabel: sameHarness ? source.profileName : source.label,
    compactDestinationLabel: sameHarness ? destination.profileName : destination.label,
  };
};

export type SessionProfileBadge =
  | {
      readonly kind: "removed";
      readonly text: "Removed";
      readonly title: string;
      readonly runtimeLabel: string;
      readonly ariaLabel: string;
    }
  | {
      readonly kind: "profile";
      readonly text: string;
      readonly title: string;
      readonly runtimeLabel: string;
      readonly ariaLabel: string;
    }
  | {
      readonly kind: "none";
      readonly runtimeLabel: string;
      readonly ariaLabel: string;
    };

/** Shared session-row profile badge presentation across desktop sidebar and mobile session list. */
export const resolveSessionProfileBadge = ({
  runtimeKind,
  runtimeProfileId,
  profiles,
  descriptorLabel,
}: {
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | null | undefined;
  profiles: readonly RuntimeProfileDescriptorLike[];
  descriptorLabel?: string | undefined;
}): SessionProfileBadge => {
  const fallbackLabel = descriptorLabel ?? RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label;
  if (profiles.length === 0) {
    return {
      kind: "none",
      runtimeLabel: fallbackLabel,
      ariaLabel: `${fallbackLabel} runtime`,
    };
  }
  const formatted = formatRuntimeProfileLabel({
    runtimeKind,
    runtimeProfileId,
    profiles,
    descriptorLabel,
  });
  if (formatted.removed) {
    return {
      kind: "removed",
      text: "Removed",
      title: `${formatted.profileName} (Removed)`,
      runtimeLabel: formatted.label,
      ariaLabel: `${formatted.label} runtime (Removed)`,
    };
  }
  if (formatted.showProfileName) {
    return {
      kind: "profile",
      text: formatted.profileName,
      title: formatted.profileName,
      runtimeLabel: formatted.label,
      ariaLabel: `${formatted.label} runtime`,
    };
  }
  return {
    kind: "none",
    runtimeLabel: formatted.label,
    ariaLabel: `${formatted.label} runtime`,
  };
};
