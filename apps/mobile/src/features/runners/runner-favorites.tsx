import type { RunnerSummary } from "@openducktor/contracts";
import { useWorkspaceModelCatalogs } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { buildModelPickerRuntimesFromCatalogs } from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import {
  catalogCheckout,
  type WorkspaceCheckoutRef,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useMemo, useState } from "react";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { ModelPickerSheet } from "@/features/model-picker/model-picker-sheet";
import { useModelFavorites } from "@/features/model-picker/use-model-favorites";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { DividedCard, SettingsIconTile, SettingsRow } from "@/ui/settings-layout";
import { useOpenedOnce } from "@/ui/use-opened-once";

const TITLE = "Favorite models";

function FavoritesSheet({
  checkout,
  visible,
  onClose,
}: {
  checkout: WorkspaceCheckoutRef;
  visible: boolean;
  onClose: () => void;
}) {
  const { favorites } = useModelFavorites(checkout.runnerId);
  const { runtime, hostProfiles, runtimeProfiles, resources } = useWorkspaceModelCatalogs(checkout);
  const { availableRuntimeDefinitions } = runtime;
  const runtimes = useMemo(
    () =>
      buildModelPickerRuntimesFromCatalogs({
        runtimeDefinitions: availableRuntimeDefinitions,
        profiles: hostProfiles,
        profileTargets: runtimeProfiles,
        resources,
      }),
    [availableRuntimeDefinitions, hostProfiles, resources, runtimeProfiles],
  );
  return (
    <ModelPickerSheet
      title={TITLE}
      runnerId={checkout.runnerId}
      visible={visible}
      runtimes={runtimes}
      selection={null}
      favorites={favorites}
      onClose={onClose}
    />
  );
}

/** The favorite models of a runner, as the desktop runner settings: the model picker with stars. */
export function RunnerFavorites({
  runner,
  disabled,
}: {
  runner: RunnerSummary;
  disabled: boolean;
}) {
  const { workspaces, selectedWorkspace } = useMobileWorkspaces();
  const [open, setOpen] = useState(false);
  const opened = useOpenedOnce(open);
  const { runnerId, status } = runner;
  const checkout = useMemo(
    () => (status === "online" ? catalogCheckout(runnerId, workspaces, selectedWorkspace) : null),
    [runnerId, selectedWorkspace, status, workspaces],
  );
  if (!checkout) return null;
  return (
    <DividedCard>
      <SettingsRow
        title={TITLE}
        leading={<SettingsIconTile icon="star" />}
        onPress={
          disabled
            ? undefined
            : () => {
                blurFocusedField();
                setOpen(true);
              }
        }
      />
      {opened ? (
        <FavoritesSheet checkout={checkout} visible={open} onClose={() => setOpen(false)} />
      ) : null}
    </DividedCard>
  );
}
