import {
  modelDefaultProblem,
  NAMING_MODEL_DETAIL,
} from "@openducktor/frontend-core/models/model-page-text";
import type { ModelsPage } from "@openducktor/frontend-core/models/use-models-page";
import { useShownDefaults } from "@openducktor/frontend-core/models/use-shown-defaults";
import { memo, type ReactElement } from "react";
import {
  FoldedRolesRow,
  ModelDefaultRow,
  ModelDefaultsTable,
} from "@/components/features/repository/model-defaults/model-defaults-table";
import { ModelSlotField } from "@/components/features/repository/model-defaults/model-slot-field";
import { HintAction } from "../repository-sharing/sharing-control";
import { ExceptionBadge, ModelExceptions } from "./model-exceptions";

type DefaultsProps = Pick<
  ModelsPage,
  | "runnerId"
  | "runnerName"
  | "selectLevel"
  | "sources"
  | "runtimeDefinitionsFor"
  | "setDefault"
  | "turnOn"
>;

const DefaultModel = memo(function DefaultModel({
  row,
  runnerId,
  runnerName,
  selectLevel,
  sources,
  runtimeDefinitionsFor,
  setDefault,
  turnOn,
}: DefaultsProps & { row: ModelsPage["defaults"][number] }) {
  const { offModel } = row;
  const problem = modelDefaultProblem(row);
  return (
    <ModelDefaultRow
      label={row.label}
      detail={row.slot.kind === "naming" ? NAMING_MODEL_DETAIL : undefined}
      problem={
        problem ? (
          <>
            {problem}{" "}
            {offModel ? (
              <HintAction disabled={false} onClick={() => turnOn(offModel)}>
                Turn it on
              </HintAction>
            ) : null}
          </>
        ) : null
      }
      actions={
        <>
          {row.exceptions.length ? (
            <ModelExceptions
              exceptions={row.exceptions.map((id) => ({ runnerId: id, text: "Other model" }))}
              subject={row.label}
              runnerName={runnerName}
              selectLevel={selectLevel}
            />
          ) : null}
          {runnerId !== null && row.own ? <ExceptionBadge /> : null}
        </>
      }
      clearLabel={runnerId === null ? "Clear" : "Reset"}
      onClear={row.own ? () => setDefault(row, null) : null}
      disabled={false}
    >
      <ModelSlotField
        isLoading={row.isLoading}
        sources={sources}
        runtimeDefinitions={runtimeDefinitionsFor(row.slot)}
        slot={row.slot}
        value={row.own}
        effective={row.effective?.model ?? null}
        readOnly={false}
        onChange={(draft) => setDefault(row, draft)}
      />
    </ModelDefaultRow>
  );
});

/** The default models of a level. The roles that use the default model fold under one row. */
export const ModelDefaultsCard = memo(function ModelDefaultsCard({
  defaults,
  ...props
}: DefaultsProps & Pick<ModelsPage, "defaults">): ReactElement {
  const { runnerId } = props;
  const { shown, folded, isExpanded, setExpanded } = useShownDefaults(defaults, runnerId);
  const renderRow = (row: ModelsPage["defaults"][number]) => (
    <DefaultModel key={row.key} row={row} {...props} />
  );
  return (
    <ModelDefaultsTable title="Default models" listKey={runnerId ?? "all"}>
      {[
        ...shown.map(renderRow),
        ...(folded.length
          ? [
              <FoldedRolesRow
                key="roles"
                isPartial={shown.some((row) => row.slot.kind === "role")}
                isExpanded={isExpanded}
                onToggle={() => setExpanded(!isExpanded)}
              />,
            ]
          : []),
        ...(isExpanded ? folded.map(renderRow) : []),
      ]}
    </ModelDefaultsTable>
  );
});
