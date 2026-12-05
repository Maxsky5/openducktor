import {
  type AgentAssetSaveFile,
  AGENT_ASSET_PATH_NAME_TOKEN,
  AGENT_ASSET_RUNTIME_KINDS,
  type AgentAssetLevel,
  type AgentAssetModelChoice,
  type AgentAssetNativeFormat,
  type AgentAssetOptionValue,
  type AgentAssetOptions,
  type RuntimeKind,
} from "@openducktor/contracts";
import type {
  AgentAssetTargets,
  AgentAssetCreatable,
} from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import type { AgentAssetFormState } from "./agent-asset-form-model";
import { KIND_LABELS, LEVEL_LABELS, runtimeList } from "./agent-asset-labels";

export const setLevel = (
  state: AgentAssetFormState,
  level: AgentAssetLevel,
  targets: AgentAssetTargets,
): AgentAssetFormState => ({
  ...state,
  level,
  runtimes: state.runtimes.filter((runtimeKind) =>
    targets.canCreate(runtimeKind, state.kind, level),
  ),
});

type NewFile = { file: AgentAssetCreatable; runtimes: RuntimeKind[] };

/**
 * The new files that a save writes for the runtimes with no copy, in the order of `runtimes`. A
 * runtime that reads an earlier new file gets that file. Another runtime gets its first location
 * that no runtime with a copy and no earlier new file reads, so no runtime gets two copies. The
 * host refuses a save that breaks this rule.
 */
const newFiles = (
  state: AgentAssetFormState,
  runtimes: readonly RuntimeKind[],
  targets: AgentAssetTargets,
): NewFile[] => {
  const files: NewFile[] = [];
  const withCopy = AGENT_ASSET_RUNTIME_KINDS.filter((kind) => state.copies[kind] !== undefined);
  for (const runtimeKind of runtimes) {
    if (state.copies[runtimeKind] !== undefined) continue;
    const covered = files.find(({ file }) => file.readers.includes(runtimeKind));
    if (covered) {
      covered.runtimes.push(runtimeKind);
      continue;
    }
    const reached = new Set([...withCopy, ...files.flatMap(({ file }) => file.readers)]);
    const file = targets
      .locations(runtimeKind, state.kind, state.level)
      .find((location) => !location.readers.some((reader) => reached.has(reader)));
    if (file) files.push({ file, runtimes: [runtimeKind] });
  }
  return files;
};

/**
 * The runtimes that already read every location of `runtimeKind`, when the save cannot give it a
 * new copy. Empty when the runtime has a copy, gets a new file, or has no location.
 */
export const placementBlockers = (
  state: AgentAssetFormState,
  runtimeKind: RuntimeKind,
  targets: AgentAssetTargets,
): RuntimeKind[] => {
  if (state.copies[runtimeKind] !== undefined) return [];
  const picked = AGENT_ASSET_RUNTIME_KINDS.filter(
    (kind) => kind === runtimeKind || state.runtimes.includes(kind),
  );
  const files = newFiles(state, picked, targets);
  if (files.some((file) => file.runtimes.includes(runtimeKind))) return [];
  const readers = targets
    .locations(runtimeKind, state.kind, state.level)
    .flatMap((location) => location.readers);
  return AGENT_ASSET_RUNTIME_KINDS.filter(
    (kind) =>
      kind !== runtimeKind &&
      readers.includes(kind) &&
      (state.copies[kind] !== undefined || files.some((file) => file.file.readers.includes(kind))),
  );
};

/**
 * The runtimes that a check or an uncheck of `runtimeKind` takes along: the runtimes of its file.
 * A check also takes the runtimes that read its new file, because the save gives it to them.
 */
const fileGroup = (
  state: AgentAssetFormState,
  runtimeKind: RuntimeKind,
  checked: boolean,
  targets: AgentAssetTargets,
): ReadonlySet<RuntimeKind> => {
  const fileId = state.copies[runtimeKind]?.ref.id;
  if (fileId !== undefined) {
    return new Set(
      AGENT_ASSET_RUNTIME_KINDS.filter((kind) => state.copies[kind]?.ref.id === fileId),
    );
  }
  const picked = AGENT_ASSET_RUNTIME_KINDS.filter(
    (kind) => kind === runtimeKind || state.runtimes.includes(kind),
  );
  const group = newFiles(state, picked, targets).find((file) =>
    file.runtimes.includes(runtimeKind),
  );
  if (!group) return new Set([runtimeKind]);
  const known = new Set(targets.runtimes);
  const readers = group.file.readers.filter(
    (kind) => state.copies[kind] === undefined && known.has(kind),
  );
  return new Set(checked ? [...group.runtimes, ...readers] : group.runtimes);
};

export const toggleRuntime = (
  state: AgentAssetFormState,
  runtimeKind: RuntimeKind,
  checked: boolean,
  targets: AgentAssetTargets,
): AgentAssetFormState => {
  const group = fileGroup(state, runtimeKind, checked, targets);
  return {
    ...state,
    runtimes: checked
      ? AGENT_ASSET_RUNTIME_KINDS.filter((kind) => group.has(kind) || state.runtimes.includes(kind))
      : state.runtimes.filter((kind) => !group.has(kind)),
  };
};

export const setModel = (
  state: AgentAssetFormState,
  runtimeKind: RuntimeKind,
  choice: AgentAssetModelChoice,
): AgentAssetFormState => ({ ...state, models: { ...state.models, [runtimeKind]: choice } });

export type RuntimeChoice = { checked: boolean; disabled: boolean; hint: string | undefined };

const COPY_HINTS = {
  inStep: { checked: undefined, unchecked: "Keeps its copy" },
  differs: { checked: "Gets these fields", unchecked: "Its copy differs" },
} as const;

const newCopyHint = (
  state: AgentAssetFormState,
  runtimeKind: RuntimeKind,
  checked: boolean,
  targets: AgentAssetTargets,
): string | undefined => {
  if (state.mode === "edit" && checked) return "Gets a new copy";
  if (state.elsewhere.includes(runtimeKind)) return "Has its own copy";
  if (!targets.canCreate(runtimeKind, state.kind, state.level)) {
    const otherLevel = state.level === "user" ? "repository" : "user";
    if (targets.canCreate(runtimeKind, state.kind, otherLevel)) {
      return `${LEVEL_LABELS[otherLevel]} level only`;
    }
    return "Not available";
  }
  if (state.mode === "edit") return "No copy yet";
  return undefined;
};

/** The groups of picked runtimes whose new copies go to one file, so they go together. */
export const sharedNewFiles = (
  state: AgentAssetFormState,
  targets: AgentAssetTargets,
): RuntimeKind[][] =>
  newFiles(state, state.runtimes, targets)
    .map((file) => file.runtimes)
    .filter((runtimes) => runtimes.length > 1);

export const runtimeChoice = (
  state: AgentAssetFormState,
  runtimeKind: RuntimeKind,
  targets: AgentAssetTargets,
): RuntimeChoice => {
  const checked = state.runtimes.includes(runtimeKind);
  if (state.copies[runtimeKind] !== undefined) {
    const hints = state.differs.includes(runtimeKind) ? COPY_HINTS.differs : COPY_HINTS.inStep;
    return { checked, disabled: false, hint: checked ? hints.checked : hints.unchecked };
  }
  const blockers = placementBlockers(state, runtimeKind, targets);
  if (blockers.length > 0) {
    // A checked runtime stays enabled, so the user can uncheck it.
    return { checked, disabled: !checked, hint: `Shares a folder with ${runtimeList(blockers)}` };
  }
  return {
    checked,
    disabled:
      state.elsewhere.includes(runtimeKind) ||
      !targets.canCreate(runtimeKind, state.kind, state.level),
    hint: newCopyHint(state, runtimeKind, checked, targets),
  };
};

export type SaveSummary = { title: string; submitLabel: string };

export const saveSummary = (state: AgentAssetFormState, openedName: string): SaveSummary => {
  const kindLabel = KIND_LABELS[state.kind].noun;
  if (state.mode === "create") {
    return { title: `New ${kindLabel}`, submitLabel: `Create ${kindLabel}` };
  }
  const added = state.runtimes.filter((runtimeKind) => !state.copies[runtimeKind]);
  if (added.length === 0) return { title: `Edit ${openedName}`, submitLabel: "Save changes" };
  const addedList = runtimeList(added);
  if (state.runtimes.every((runtimeKind) => !state.copies[runtimeKind])) {
    return { title: `Add ${openedName} to ${addedList}`, submitLabel: `Add to ${addedList}` };
  }
  return { title: `Edit ${openedName}`, submitLabel: `Save and add to ${addedList}` };
};

export type NativeSection = {
  key: string;
  runtimes: RuntimeKind[];
  /** The copy that the save updates, or the location of the new file. */
  target: AgentAssetSaveFile["target"];
  /** The path of the file. A new file shows `<name>` until the form has a name. */
  path: string | null;
  /** True when the save creates the file. */
  isNew: boolean;
  gitTracked: boolean;
  format: AgentAssetNativeFormat;
  text: string;
  options: AgentAssetOptions;
};

export const nativeSections = (
  state: AgentAssetFormState,
  targets: AgentAssetTargets,
): NativeSection[] => {
  const sections = new Map<string, NativeSection>();
  const files = newFiles(state, state.runtimes, targets);
  const newFileOf = (runtimeKind: RuntimeKind) => {
    const shared = files.find((file) => file.runtimes.includes(runtimeKind));
    return shared ? { key: `new:${shared.file.location}`, file: shared.file } : null;
  };
  for (const runtimeKind of state.runtimes) {
    const copy = state.copies[runtimeKind];
    const created = copy ? null : newFileOf(runtimeKind);
    const key = copy?.ref.id ?? created?.key;
    const format = copy?.format ?? created?.file.nativeFormat;
    const target = copy ? { update: copy.ref } : created && { location: created.file.location };
    if (key === undefined || format === undefined || !target) continue;
    const section: NativeSection = sections.get(key) ?? {
      key,
      runtimes: [],
      target,
      path:
        copy?.path ??
        created?.file.pathTemplate.replace(
          AGENT_ASSET_PATH_NAME_TOKEN,
          state.name.trim() || "<name>",
        ) ??
        null,
      isNew: copy === undefined,
      gitTracked: copy?.gitTracked ?? false,
      format,
      text: state.nativeTexts[runtimeKind] ?? "",
      options: state.nativeOptions[runtimeKind] ?? {},
    };
    section.runtimes.push(runtimeKind);
    sections.set(key, section);
  }
  return [...sections.values()];
};

/** Sets one option of the file of `runtimes`. `undefined` removes it, so the default applies. */
export const setSectionOption = (
  state: AgentAssetFormState,
  runtimes: readonly RuntimeKind[],
  key: string,
  value: AgentAssetOptionValue | undefined,
): AgentAssetFormState => {
  const { [key]: _previous, ...rest } = state.nativeOptions[runtimes[0] ?? "claude"] ?? {};
  const options = value === undefined ? rest : { ...rest, [key]: value };
  return {
    ...state,
    nativeOptions: {
      ...state.nativeOptions,
      ...Object.fromEntries(runtimes.map((runtimeKind) => [runtimeKind, options])),
    },
  };
};

export const setSectionText = (
  state: AgentAssetFormState,
  runtimes: readonly RuntimeKind[],
  text: string,
): AgentAssetFormState => ({
  ...state,
  nativeTexts: {
    ...state.nativeTexts,
    ...Object.fromEntries(runtimes.map((runtimeKind) => [runtimeKind, text])),
  },
});
