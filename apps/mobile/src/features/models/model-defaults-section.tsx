import type { RunnerId } from "@openducktor/contracts";
import { plural } from "@openducktor/frontend-core/lib/plural";
import type { ModelDefaultRow } from "@openducktor/frontend-core/models/model-defaults";
import {
  modelDefaultProblem,
  modelDefaultSource,
  ROLES_TEXT,
} from "@openducktor/frontend-core/models/model-page-text";
import { modelDefaultText, useModelSlot } from "@openducktor/frontend-core/models/use-model-slot";
import type { ModelsPage } from "@openducktor/frontend-core/models/use-models-page";
import { useShownDefaults } from "@openducktor/frontend-core/models/use-shown-defaults";
import { type ReactElement, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { EffortField, ModelField, SpeedField } from "@/features/model-picker/model-field";
import { effortPlaceholder, modelSummary } from "@/features/model-picker/model-field-model";
import { Button } from "@/ui/button";
import { useAppTheme } from "@/theme/app-theme-context";
import { Callout } from "@/ui/callout";
import { Icon } from "@/ui/icon";
import { FormBody, FormField, FormLead, MenuSelect } from "@/ui/form-rows";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { DividedCard, SettingsRow, SettingsSection } from "@/ui/settings-layout";
import { SkeletonFrame, TextPlaceholder } from "@/ui/placeholders";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";

type DefaultsProps = {
  page: ModelsPage;
  /** True while a change cannot reach the host. */
  disabled: boolean;
  onOpenRunner: (runnerId: RunnerId) => void;
};

/** The model of one default in the level of the page. Each change saves at once. */
function ModelDefaultForm({
  row,
  page,
  disabled,
  onOpenRunner,
}: DefaultsProps & { row: ModelDefaultRow }): ReactElement {
  const { runnerId, sources } = page;
  const slot = useModelSlot({
    sources,
    runtimeDefinitions: page.runtimeDefinitionsFor(row.slot),
    slot: row.slot,
    value: row.own,
    effective: row.effective?.model ?? null,
    readOnly: disabled,
    onChange: (draft) => page.setDefault(row, draft),
  });
  const {
    runtimes,
    value,
    controls,
    hasAllOptions,
    selectedValue,
    select,
    updateField,
    placeholder,
  } = slot;
  const caption = modelSummary(runtimes, controls.selectedPickerValue).title ?? "Model";
  const problem = modelDefaultProblem(row);
  const source = row.own ? null : modelDefaultSource(row, runnerId);
  const { offModel } = row;
  return (
    <FormBody>
      {source ? <FormLead text={`${source}.`} /> : null}
      {problem ? (
        <Callout
          tone="warning"
          message={problem}
          action={
            offModel ? (
              <Button
                label="Turn it on"
                variant="outline"
                size="sm"
                command
                disabled={disabled}
                onPress={() => page.turnOn(offModel)}
              />
            ) : undefined
          }
        />
      ) : null}
      <ModelField
        runnerId={runnerId}
        favoriteState={sources.favoriteState}
        runtimes={runtimes}
        selection={selectedValue}
        inherited={controls.selectedPickerValue}
        placeholder={placeholder}
        disabled={disabled}
        onChoose={select}
      />
      {row.effective ? (
        <EffortField
          effort={{
            options: controls.variantOptions,
            value: value.variant,
            placeholder: effortPlaceholder({ loading: false, hasModel: true }),
            caption,
            disabled,
            onSelect: (variant) => updateField("variant", variant),
          }}
        />
      ) : null}
      {hasAllOptions ? (
        <SpeedField key={controls.speed?.key} control={controls.speed} caption={caption} />
      ) : null}
      {hasAllOptions && row.effective && controls.profileOptions.length ? (
        <FormField label="Agent">
          <MenuSelect
            title="Agent"
            icon="bot"
            choices={controls.profileOptions}
            selected={value.profileId}
            placeholder="Default agent"
            disabled={disabled}
            onSelect={(profileId) => updateField("profileId", profileId)}
          />
        </FormField>
      ) : null}
      {row.exceptions.length ? (
        <FormField label="Exceptions" hint="These runners use another model.">
          <DividedCard>
            {row.exceptions.map((id) => (
              <SettingsRow key={id} title={page.runnerName(id)} onPress={() => onOpenRunner(id)} />
            ))}
          </DividedCard>
        </FormField>
      ) : null}
      {row.own ? (
        <Button
          icon="rotate-ccw"
          label={runnerId === null ? "Clear" : "Reset"}
          variant="outline"
          command
          onPress={() => page.setDefault(row, null)}
        />
      ) : null}
    </FormBody>
  );
}

/** The model of a row. Null when its source says it all, or while the catalog that names it loads. */
const modelTextOf = (row: ModelDefaultRow, { catalogResources }: ModelsPage["sources"]) => {
  if (row.isLoading || (row.slot.kind === "role" && row.isInherited)) return null;
  if (row.effective) return modelDefaultText(row.effective.model, catalogResources);
  return row.slot.kind === "naming" ? "Off" : "Not set";
};

/** The roles that use the default model, in one row that shows or hides the rows under it. */
function RolesRow({
  isPartial,
  isExpanded,
  onPress,
}: {
  /** Other roles have a row, because they have their own model. */
  isPartial: boolean;
  isExpanded: boolean;
  onPress: () => void;
}): ReactElement {
  const theme = useAppTheme();
  return (
    <Touchable
      feedback="highlight"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ expanded: isExpanded }}
      style={styles.roles}
    >
      <View style={styles.rolesText}>
        <Text weight="medium">{isPartial ? ROLES_TEXT.some : ROLES_TEXT.all}</Text>
        {isExpanded ? null : (
          <Text variant="subhead" tone="tertiary">
            {ROLES_TEXT.model}
          </Text>
        )}
      </View>
      <View style={isExpanded && styles.rolesOpen}>
        <Icon name="chevron-down" size={16} colorValue={theme.colors.tertiaryLabel} />
      </View>
    </Touchable>
  );
}

/** The default, naming and role models of the level. A row opens its model in a sheet. */
export function ModelDefaultsSection(props: DefaultsProps): ReactElement {
  const { page, onOpenRunner } = props;
  const { defaults, runnerId, sources } = page;
  const { shown: pinned, folded, isExpanded, setExpanded } = useShownDefaults(defaults, runnerId);
  const [openKey, setOpenKey] = useState<string | null>(null);
  // The sheet keeps its content while it closes.
  const [shownKey, setShownKey] = useState<string | null>(null);
  const shown = defaults.find((row) => row.key === shownKey);
  const close = () => setOpenKey(null);
  const renderRow = (row: ModelDefaultRow) => {
    const problem = modelDefaultProblem(row);
    const source = [
      modelDefaultSource(row, runnerId) ?? [],
      ...(row.exceptions.length ? [plural(row.exceptions.length, "exception")] : []),
    ]
      .flat()
      .join(" · ");
    const model = modelTextOf(row, sources);
    return (
      <SettingsRow
        key={row.key}
        title={row.label}
        description={[model, source].filter(Boolean).join("\n")}
        detail={
          <>
            {row.isLoading && !row.isInherited ? (
              <SkeletonFrame label="Loading the model">
                <TextPlaceholder variant="subhead" width={120} />
              </SkeletonFrame>
            ) : null}
            {problem ? (
              <Text variant="footnote" tone="amber">
                {problem}
              </Text>
            ) : null}
          </>
        }
        accessibilityLabel={[row.label, model, source, problem].filter(Boolean).join(", ")}
        accessibilityHint="Opens the model of this default."
        onPress={() => {
          blurFocusedField();
          setShownKey(row.key);
          setOpenKey(row.key);
        }}
      />
    );
  };
  return (
    <SettingsSection title="Default models">
      <DividedCard>
        {pinned.map(renderRow)}
        {folded.length ? (
          <RolesRow
            key="roles"
            isPartial={pinned.some((row) => row.slot.kind === "role")}
            isExpanded={isExpanded}
            onPress={() => setExpanded(!isExpanded)}
          />
        ) : null}
        {isExpanded ? folded.map(renderRow) : null}
      </DividedCard>
      {shown ? (
        <InPlaceSheet visible={openKey !== null} title={shown.label} onClose={close}>
          <ModelDefaultForm
            {...props}
            key={`${runnerId}:${shown.key}`}
            row={shown}
            onOpenRunner={(id) => {
              close();
              onOpenRunner(id);
            }}
          />
        </InPlaceSheet>
      ) : null}
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The size of a settings row, whose chevron points to the right.
  roles: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.md,
    paddingHorizontal: theme.space.lg,
    paddingVertical: 14,
    backgroundColor: theme.desktop.raised,
  },
  rolesText: { flex: 1, minWidth: 0, gap: theme.space.xxs },
  rolesOpen: { transform: [{ rotate: "180deg" }] },
}));
