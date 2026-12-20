import {
  type AgentSpeedLevel,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
} from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  type AgentModelSelection,
  sessionModelDescriptor,
  isCatalogModelDisabled,
  STANDARD_SPEED,
} from "@openducktor/core";
import { useCallback, useMemo, useState } from "react";
import { errorMessage } from "../../lib/errors";

export type SpeedControlModel = {
  key: string;
  /** The selected level ID, or `standard`. */
  choice: string;
  /** The levels above standard that the selected model supports. */
  levels: AgentSpeedLevel[];
  blockedReason: string | undefined;
  pending: boolean;
  disabled: boolean;
  error: string | null;
  onChange: (choice: string) => void;
};

/** A model without speed levels. One value keeps the control stable. */
const NO_SPEED_LEVELS: AgentSpeedLevel[] = [];

type SpeedChange = { key: string; choice: string; pending: boolean; error: string | null };

/** Returns no control when the runtime cannot change speed. */
export function useSpeedControl({
  key,
  runtimeKind,
  catalog,
  selection,
  disabled: controlDisabled,
  onSelect,
}: {
  key: string;
  runtimeKind: RuntimeKind | null;
  catalog: AgentModelCatalog | null;
  selection: AgentModelSelection | null;
  disabled: boolean;
  onSelect: (speed: string) => Promise<void> | void;
}): SpeedControlModel | null {
  const [change, setChange] = useState<SpeedChange | null>(null);
  const supported =
    runtimeKind !== null &&
    RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].capabilities.speed.support !== "none";
  const current = change?.key === key ? change : null;
  const model = catalog && selection ? sessionModelDescriptor(catalog, selection) : null;
  const disabled =
    controlDisabled || Boolean(catalog && selection && isCatalogModelDisabled(catalog, selection));
  const availability = catalog?.speedAvailability;
  const choice = current?.pending ? current.choice : (selection?.speed ?? STANDARD_SPEED);
  const levels = model?.speedLevels ?? NO_SPEED_LEVELS;
  const blockedReason =
    availability?.status === "blocked" ? availability.reason.message : undefined;
  const pending = current?.pending ?? false;
  const error = current?.error ?? null;
  const onChange = useCallback(
    (next: string) => {
      const requested: SpeedChange = { key, choice: next, pending: true, error: null };
      setChange(requested);
      void Promise.resolve()
        .then(() => onSelect(next))
        .then(
          () => setChange((value) => (value === requested ? null : value)),
          (cause: unknown) =>
            setChange((value) =>
              value === requested
                ? { ...requested, pending: false, error: errorMessage(cause) }
                : value,
            ),
        );
    },
    [key, onSelect],
  );
  // The composer reads this control, so it keeps its identity while its values hold.
  const control = useMemo(
    () => ({ key, choice, levels, blockedReason, pending, disabled, error, onChange }),
    [blockedReason, choice, disabled, error, key, levels, onChange, pending],
  );
  return supported ? control : null;
}
