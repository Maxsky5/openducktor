import {
  type PropsWithChildren,
  type ReactElement,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { lazyDialog } from "@/lib/lazy-dialog";
import type { SettingsDeepLink } from "./settings-deep-link";
import { SettingsModalContext } from "./settings-modal-context";
import { INITIAL_NAVIGATION, type Navigation } from "./settings-modal-open-state";
import { SettingsModalOpenButton, SettingsModalTrigger } from "./settings-modal-trigger";
import {
  useSettingsModalRequests,
  type SettingsModalOpenRequest,
} from "./use-settings-modal-requests";

export { useSettingsModal } from "./settings-modal-context";

const { Dialog: SettingsDialog, preload: preloadSettingsDialog } = lazyDialog(() =>
  import("./settings-dialog").then((module) => module.SettingsDialog),
);
export { preloadSettingsDialog };

const TRIGGER_FOCUS_RETURN = { kind: "trigger" } as const;

type SettingsModalProps = {
  triggerClassName?: string;
  triggerIconOnly?: boolean;
  triggerSize?: "default" | "sm" | "lg" | "icon";
  triggerLabel?: string;
  deepLink?: SettingsDeepLink;
  onOpenChange?: (open: boolean) => void;
};

export function SettingsModal(props: SettingsModalProps): ReactElement {
  const context = useContext(SettingsModalContext);
  if (!context) return <LocalSettingsModal {...props} />;

  const request: SettingsModalOpenRequest = {};
  if (props.deepLink) request.deepLink = props.deepLink;
  if (props.onOpenChange) request.onOpenChange = props.onOpenChange;

  return (
    <SettingsModalOpenButton
      className={props.triggerClassName}
      iconOnly={props.triggerIconOnly ?? false}
      label={props.triggerLabel ?? "Settings"}
      size={props.triggerSize ?? (props.triggerIconOnly ? "icon" : "sm")}
      onClick={() => context.openSettings(request)}
    />
  );
}

export function SettingsModalProvider({ children }: PropsWithChildren): ReactElement {
  const { activeRequest, openSettings, handleOpenChange } = useSettingsModalRequests();
  const [navigation, setNavigation] = useState(INITIAL_NAVIGATION);
  const handleDialogOpenChange = useCallback(
    (open: boolean, next: Navigation): void => {
      if (!open) setNavigation(next);
      handleOpenChange(open);
    },
    [handleOpenChange],
  );

  const contextValue = useMemo(() => ({ openSettings }), [openSettings]);

  return (
    <SettingsModalContext.Provider value={contextValue}>
      {children}
      {activeRequest ? (
        <SettingsDialog
          key={activeRequest.id}
          open
          focusReturn={{ kind: "opener", element: activeRequest.trigger }}
          initialNavigation={navigation}
          deepLink={activeRequest.deepLink}
          onOpenChange={handleDialogOpenChange}
        />
      ) : null}
    </SettingsModalContext.Provider>
  );
}

function LocalSettingsModal({
  triggerClassName,
  triggerIconOnly = false,
  triggerSize = triggerIconOnly ? "icon" : "sm",
  triggerLabel = "Settings",
  deepLink,
  onOpenChange,
}: SettingsModalProps): ReactElement {
  const [open, setOpen] = useState(false);
  const handleOpenChange = useCallback(
    (nextOpen: boolean): void => {
      setOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [onOpenChange],
  );

  return (
    <SettingsDialog
      open={open}
      focusReturn={TRIGGER_FOCUS_RETURN}
      deepLink={deepLink}
      onOpenChange={handleOpenChange}
    >
      <SettingsModalTrigger
        className={triggerClassName}
        iconOnly={triggerIconOnly}
        label={triggerLabel}
        size={triggerSize}
      />
    </SettingsDialog>
  );
}
