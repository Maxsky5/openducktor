import type { RunnerId, RuntimeKind } from "@openducktor/contracts";
import { type ModelUse, modelUsesOfRow } from "@openducktor/frontend-core/models/model-defaults";
import {
  type ModelListGroup,
  type ModelListRow,
  modelGroupState,
  repeatedModelNames,
} from "@openducktor/frontend-core/models/model-list";
import {
  modelGroupCount,
  modelGroupLabel,
  onlyOnText,
} from "@openducktor/frontend-core/models/model-page-text";

/** The ends of the card that holds every provider. */
type CardEnds = { first: boolean; last: boolean };

export type ModelGroupItem = {
  type: "group";
  key: string;
  runtimeKind: RuntimeKind;
  label: string;
  /** The runners that have the models, when others do not. */
  onlyOn: string | null;
  /** How many of the shown models are on, such as "2 of 5 on". */
  count: string;
  /** The shown models of the provider. */
  rows: readonly ModelListRow[];
  enabled: boolean | "mixed";
  isOpen: boolean;
} & CardEnds;

export type ModelItem = {
  type: "model";
  key: string;
  row: ModelListRow;
  /** The runtime and provider, for the name of the switch. */
  groupLabel: string;
  /** Another model of the group has the same name. */
  showId: boolean;
  /** The labels of the defaults that use the model. */
  uses: string;
} & CardEnds;

/** The place of the models that load: of one runtime, or of all while the runtimes are not known. */
export type LoadingItem = {
  type: "loading";
  key: string;
  runtimeKind: RuntimeKind | null;
  label: string;
} & CardEnds;

export const LOADING_MODELS: LoadingItem = {
  type: "loading",
  key: "loading",
  runtimeKind: null,
  label: "",
  first: true,
  last: true,
};

export type ModelsListItem = ModelGroupItem | ModelItem | LoadingItem;

/** The providers as the rows of one card. The models of an open provider follow its row. */
export const modelsListItems = (
  visibleGroups: readonly ModelListGroup[],
  {
    groups,
    openGroups,
    uses,
    runnerName,
  }: {
    /** Every provider, also one that the filters leave out. */
    groups: readonly ModelListGroup[];
    /** The keys of the providers whose models show. */
    openGroups: ReadonlySet<string>;
    uses: readonly ModelUse[];
    runnerName: (runnerId: RunnerId) => string;
  },
): ModelsListItem[] => {
  const ends = { first: false, last: false };
  const items = visibleGroups.flatMap((group): ModelsListItem[] => {
    const label = modelGroupLabel(group, groups);
    const { key, runtimeKind, rows } = group;
    if (group.isLoading)
      return [{ type: "loading", key, runtimeKind, label: group.runtimeLabel, ...ends }];
    const repeatedNames = repeatedModelNames(rows);
    const isOpen = openGroups.has(key);
    return [
      {
        type: "group",
        key,
        runtimeKind,
        label,
        onlyOn: group.onlyOn && onlyOnText(group.onlyOn, runnerName),
        count: modelGroupCount(rows),
        rows,
        enabled: modelGroupState(rows),
        isOpen,
        ...ends,
      },
      ...(isOpen ? rows : []).map((row): ModelItem => ({
        type: "model",
        key: row.key,
        row,
        groupLabel: label,
        showId: repeatedNames.has(row.name),
        uses: modelUsesOfRow(row, uses)
          .map((use) => use.label)
          .join(" · "),
        ...ends,
      })),
    ];
  });
  const last = items.length - 1;
  return items.map((item, index) =>
    index === 0 || index === last ? { ...item, first: index === 0, last: index === last } : item,
  );
};
